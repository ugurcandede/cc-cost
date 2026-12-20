import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import { ArchiveError, INDEX, OLD_PRICING, OVERRIDES, decode, headerPath, hostMachine, monthPath, oldHeaderPath, pricesPath } from '../../src/archive/files.ts';
import { renameMachine } from '../../src/archive/manage.ts';
import { syncArchive } from '../../src/archive/sync.ts';
import { ConfigError, configFile, loadConfig, saveConfig, type Config } from '../../src/cli/config.ts';
import { pricing } from '../../src/cli/commands/pricing.ts';
import { createContext, type Io } from '../../src/cli/context.ts';
import { loadAll, lockFile, message, syncThisMachine, withLock, type SyncDeps } from '../../src/cli/data.ts';
import { BUNDLED, chooseTable } from '../../src/core/pricing.ts';
import { loadPrices } from '../../src/archive/prices.ts';
import { T_LEN, type Header, type Row } from '../../src/core/types.ts';
import { accountId, folderKey } from '../../src/scan/accounts.ts';
import { scan } from '../../src/scan/scan.ts';
import { folderStore } from '../../src/store/folder.ts';
import { SshError } from '../../src/store/ssh.ts';
import { sync as sync20 } from '../v2/sync.ts';
import { memoryStore } from '../archive/memory.ts';
import { call, claudeDir, owner } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';

const NOW = new Date('2026-09-12T12:00:00Z');
const PAGE = fs.readFileSync(new URL('../fixtures/pricing-2026-12-19.md', import.meta.url), 'utf8');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A home of its own with the data folder and Claude folders named in the environment; each ctx() is a new run
function setup({ config, claude = [], argv = ['--offline'], data = tempDir('cc-cost-data-'), now = NOW }: {
    config?: Config; claude?: string[]; argv?: string[]; data?: string; now?: Date;
} = {}) {
    const home = tempDir('cc-cost-home-');
    const env = {
        HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), APPDATA: path.join(home, 'AppData'),
        CC_COST_DIR: data, CLAUDE_CONFIG_DIR: claude.join(','),
    };
    const file = configFile(env, 'linux');
    if (config) saveConfig(file, config);
    const io: Io = {
        out() {}, err() {}, env, platform: 'linux', now: () => now, interactive: false, color: false,
        input: {} as Io['input'], output: {} as Io['output'],
    };
    return { data, file, configDir: path.dirname(file), ctx: () => createContext(argv, io) };
}

const noFetch = async (): Promise<string> => {
    throw new Error('no network in tests');
};
const run = (ctx: ReturnType<typeof createContext>, deps: SyncDeps = {}) => syncThisMachine(ctx, { hostname: () => 'test-host', fetch: noFetch, ...deps });
const done = async (...args: Parameters<typeof run>) => {
    const r = await run(...args);
    assert.ok(!r.skipped);
    return r;
};
const files = (dir: string) => folderStore(dir).read('all');
const header = (f: Map<string, string>, m: string) => decode(headerPath(m), f.get(headerPath(m))!) as Header;
const config = (file: string) => loadConfig(file).config;
const calls = (rows: { t: number[] }[]) => rows.reduce((n, r) => n + r.t[5]!, 0);
const costOf = (rows: { cost: number }[]) => rows.reduce((n, r) => n + r.cost, 0);
const kind = (k: ArchiveError['kind'], where: { file?: string; machine?: string }) => (e: unknown) =>
    e instanceof ArchiveError && e.kind === k && e.file === where.file && e.machine === where.machine;

test('a first run with no Claude folder syncs an empty scan under the hostname; a fresh install gets no setup', async () => {
    const s = setup();
    const r = await done(s.ctx());
    assert.deepEqual([r.machine, r.files, r.duplicates, r.removed, r.prices.note], ['test-host', 0, 0, [], 'offline']);
    const c = config(s.file);
    assert.equal(c.machine, 'test-host');
    assert.match(c.machineId!, UUID);
    assert.equal(c.setup, undefined);
    const f = await files(s.data);
    assert.deepEqual([...f.keys()].sort(), [INDEX, headerPath('test-host')].sort());
    assert.deepEqual(r.written.sort(), [...f.keys()].sort());
    assert.equal(header(f, 'test-host').id, c.machineId);
    // the system's hostname by default
    const r2 = await syncThisMachine(setup().ctx(), { fetch: noFetch });
    assert.equal(!r2.skipped && r2.machine, hostMachine(os.hostname()));
});

test('a fresh install scans twice on its first run, once after; the config is written once', async () => {
    const s = setup({ claude: [claudeDir({ 'a.jsonl': [call('1'), call('1'), call('2')] })] });
    let n = 0;
    const counted: typeof scan = (dirs, opts) => (n++, scan(dirs, opts));
    const ctx = s.ctx();
    const r = await done(ctx, { scan: counted, hostname: () => 'my laptop' });
    assert.deepEqual([n, r.machine, r.files, r.duplicates], [2, 'my_laptop', 1, 1]);
    assert.equal(ctx.config.machine, 'my_laptop', 'the run goes on with the saved config');
    assert.equal(ctx.settings.machineId, config(s.file).machineId);
    const text = fs.readFileSync(s.file, 'utf8');
    n = 0;
    await done(s.ctx(), { scan: counted, hostname: () => 'renamed-host' });
    assert.equal(n, 1);
    assert.equal(fs.readFileSync(s.file, 'utf8'), text, 'a frozen name survives a hostname change');
    const loaded = await loadAll(s.ctx(), BUNDLED);
    assert.deepEqual([loaded.snaps.map((x) => x.machine), calls(loaded.rows)], [['my_laptop'], 2]);
});

test('an existing 3.0 config: its name and id, one scan, the config untouched', async () => {
    const s = setup({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    // as a hand edit leaves it: saving would rewrite it in cc-cost's layout
    const text = JSON.stringify({ machine: 'desk', machineId: 'id-desk', setup: true });
    fs.mkdirSync(s.configDir, { recursive: true });
    fs.writeFileSync(s.file, text);
    let n = 0;
    await done(s.ctx(), { scan: (d, o) => (n++, scan(d, o)) });
    assert.equal(n, 1);
    assert.equal(fs.readFileSync(s.file, 'utf8'), text);
    assert.equal(header(await files(s.data), 'desk').id, 'id-desk');
});

// The data 2.0 wrote for these transcripts
async function data20(machine: string, claude: string) {
    const data = tempDir('cc-cost-data-');
    await sync20({ syncDir: data, machine, lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [claude] });
    return data;
}

test('2.0 config with a machine: the name is kept, the id and setup are written, the archive is converted with the same totals', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1'), call('2', { sessionId: 's2', timestamp: '2026-09-01T10:00:00.000Z' })] });
    const data = await data20('old-mac', claude);
    const s = setup({ config: { machine: 'old-mac', timezone: 'UTC', lang: 'en' }, claude: [claude], data });
    const before = await loadAll(s.ctx(), BUNDLED);
    assert.deepEqual(before.old, ['old-mac']);
    const r = await done(s.ctx());
    const c = config(s.file);
    assert.deepEqual([r.machine, c.machine, c.setup, c.lang], ['old-mac', 'old-mac', true, 'en']);
    assert.match(c.machineId!, UUID);
    const f = await files(data);
    assert.equal(f.has(oldHeaderPath('old-mac')), false);
    assert.ok(r.removed.includes(oldHeaderPath('old-mac')));
    assert.equal(header(f, 'old-mac').id, c.machineId);
    const after = await loadAll(s.ctx(), BUNDLED);
    assert.deepEqual(after.old, []);
    assert.deepEqual([calls(after.rows), costOf(after.rows)], [calls(before.rows), costOf(before.rows)]);
    assert.equal(calls(after.rows), 2);
});

test('2.0 config without a machine: the machine holding this one\'s sessions, not the hostname', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const data = await data20('laptop', claude);
    const s = setup({ config: { lang: 'tr' }, claude: [claude], data });
    const r = await done(s.ctx());
    const c = config(s.file);
    assert.deepEqual([r.machine, c.machine, c.setup, c.lang], ['laptop', 'laptop', true, 'tr']);
    assert.match(c.machineId!, UUID);
    const f = await files(data);
    assert.equal(header(f, 'laptop').id, c.machineId);
    assert.equal(f.has(headerPath('test-host')), false);
});

test('a header of the machine found keeps its id; a header of another machine under the hostname stops the sync', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const data = tempDir('cc-cost-data-');
    // reinstalled: its data has an id, its config is gone
    await done(setup({ config: { machine: 'pc', machineId: 'id-pc' }, claude: [claude], data }).ctx());
    const again = setup({ claude: [claude], data });
    assert.equal((await done(again.ctx())).machine, 'pc');
    assert.deepEqual([config(again.file).machineId, config(again.file).setup], ['id-pc', undefined]);

    // another machine called test-host, with other sessions
    const other = tempDir('cc-cost-data-');
    await done(setup({ config: { machine: 'test-host', machineId: 'id-other' }, claude: [claudeDir({ 'a.jsonl': [call('9', { sessionId: 'x' })] })], data: other }).ctx());
    const before = await files(other);
    const s = setup({ claude: [claude], data: other, argv: [] });
    let fetched = 0;
    await assert.rejects(run(s.ctx(), { fetch: async () => (fetched++, PAGE) }), kind('id', { machine: 'test-host' }));
    assert.equal(fetched, 0, 'refused before the prices');
    assert.deepEqual(await files(other), before, 'nothing written, its prices file neither');
    assert.equal(fs.existsSync(s.file), false, 'the next run asks again');
});

test('a fresh rename.lock skips the sync without reading or writing; an old one is ignored', async () => {
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' } });
    const ctx = s.ctx();
    const cache = path.join(s.configDir, 'pricing-cache.json');
    fs.writeFileSync(cache, '{}');
    for (const minutes of [-9, 9]) {
        fs.writeFileSync(lockFile(ctx, 'rename'), new Date(NOW.getTime() - minutes * 60e3).toISOString());
        let scanned = false;
        assert.deepEqual(await run(ctx, { scan: async (d, o) => ((scanned = true), scan(d, o)) }), { skipped: 'rename' });
        assert.equal(scanned, false);
        assert.deepEqual([...(await files(s.data)).keys()], []);
        assert.ok(fs.existsSync(cache));
        assert.equal(fs.existsSync(lockFile(ctx, 'sync')), false);
    }
    for (const lock of [new Date(NOW.getTime() - 11 * 60e3).toISOString(), new Date(NOW.getTime() + 11 * 60e3).toISOString(), 'garbage']) {
        fs.writeFileSync(lockFile(ctx, 'rename'), lock);
        assert.equal((await done(ctx)).machine, 'pc');
        assert.equal(fs.existsSync(cache), false, '1.x\'s price cache goes, as in 2.0');
        assert.ok(fs.existsSync(lockFile(ctx, 'rename')), 'another run\'s lock stays');
    }
});

test('sync.lock holds the time while the sync runs and is gone after it, also after a failure', async () => {
    const s = setup({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const ctx = s.ctx();
    const lock = lockFile(ctx, 'sync');
    const seen: string[] = [];
    await done(ctx, { scan: async (d, o) => (seen.push(fs.readFileSync(lock, 'utf8')), scan(d, o)) });
    assert.deepEqual(seen, [NOW.toISOString(), NOW.toISOString()]);
    assert.equal(fs.existsSync(lock), false);
    await assert.rejects(run(ctx, { scan: async () => {
        assert.ok(fs.existsSync(lock));
        throw new Error('scan failed');
    } }), { message: 'scan failed' });
    assert.equal(fs.existsSync(lock), false);
});

test('two syncs at once: the second is skipped, without reading or writing; the first goes on and removes its lock', async () => {
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' }, claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const ctx = s.ctx();
    let second: unknown;
    const r = await done(ctx, { scan: async (d, o) => {
        second = await run(s.ctx(), { scan: () => assert.fail('the second sync scanned') });
        return scan(d, o);
    } });
    assert.deepEqual(second, { skipped: 'sync' });
    assert.equal(r.machine, 'pc');
    assert.equal(fs.existsSync(lockFile(ctx, 'sync')), false);
});

test('withLock: a second taker while the first holds the lock gets busy; a stale lock (over 10 minutes either way, or unreadable) is replaced', async () => {
    const s = setup();
    const ctx = s.ctx();
    const file = lockFile(ctx, 'rename');
    const busy = () => 'busy';
    assert.equal(await withLock(ctx, 'rename', busy, () => withLock(s.ctx(), 'rename', busy, async () => 'second')), 'busy');
    assert.equal(fs.existsSync(file), false);
    for (const minutes of [-9, 9]) {
        const fresh = new Date(NOW.getTime() - minutes * 60e3).toISOString();
        fs.writeFileSync(file, fresh);
        assert.equal(await withLock(ctx, 'rename', busy, async () => 'ran'), 'busy');
        assert.equal(fs.readFileSync(file, 'utf8'), fresh, 'the other run\'s lock stays');
    }
    for (const stale of [new Date(NOW.getTime() - 11 * 60e3).toISOString(), new Date(NOW.getTime() + 11 * 60e3).toISOString(), 'garbage']) {
        fs.writeFileSync(file, stale);
        assert.equal(await withLock(ctx, 'rename', busy, async () => fs.readFileSync(file, 'utf8')), NOW.toISOString(), stale);
        assert.equal(fs.existsSync(file), false);
    }
});

test('withLock: a lock that cannot be written for another reason than being there is thrown', async () => {
    const ctx = setup().ctx();
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const write = mock.method(fs, 'writeFileSync', () => {
        throw denied;
    });
    try {
        await assert.rejects(withLock(ctx, 'sync', () => 'busy', async () => 'ran'), denied);
    } finally {
        write.mock.restore();
    }
});

test('a rename marker: the rename is finished first, then the sync runs as the new name', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const data = tempDir('cc-cost-data-');
    const base = { machine: 'a', machineId: 'id-a', setup: true } as const;
    await done(setup({ config: base, claude: [claude], data }).ctx());

    // cut off before anything moved
    const s = setup({ config: { ...base, renaming: { from: 'a', to: 'b' } }, claude: [claude], data });
    const r = await done(s.ctx());
    assert.equal(r.machine, 'b');
    assert.deepEqual(config(s.file), { machine: 'b', machineId: 'id-a', setup: true });
    let f = await files(data);
    assert.deepEqual([f.has(headerPath('a')), header(f, 'b').id], [false, 'id-a']);

    // cut off after the files moved, before the config was saved
    await renameMachine(folderStore(data), 'b', 'c');
    const t = setup({ config: { ...base, machine: 'b', renaming: { from: 'b', to: 'c' } }, claude: [claude], data });
    assert.equal((await done(t.ctx())).machine, 'c');
    assert.deepEqual(config(t.file), { machine: 'c', machineId: 'id-a', setup: true });
    f = await files(data);
    assert.deepEqual([f.has(headerPath('b')), header(f, 'c').id], [false, 'id-a']);
    assert.equal(calls((await loadAll(t.ctx(), BUNDLED)).rows), 1);

    // the new name taken meanwhile: the marker stays, nothing is synced
    await done(setup({ config: { machine: 'd', machineId: 'id-d' }, data }).ctx());
    const u = setup({ config: { machine: 'c', machineId: 'id-a', renaming: { from: 'c', to: 'd' } }, claude: [claude], data });
    await assert.rejects(done(u.ctx()), kind('exists', { machine: 'd' }));
    assert.deepEqual(config(u.file).renaming, { from: 'c', to: 'd' });
});

test('a first run cut off after its header: the config already holds the id the header has', async () => {
    const s = setup({ config: { machine: 'old-mac' }, claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const store = memoryStore();
    store.stopAt = INDEX; // written after the months and the header
    const ctx = s.ctx();
    Object.defineProperty(ctx, 'store', { value: store });
    await assert.rejects(done(ctx), { message: `stopped at ${INDEX}` });
    const c = config(s.file);
    assert.deepEqual([c.machine, c.setup], ['old-mac', true]);
    assert.equal((decode(headerPath('old-mac'), store.files.get(headerPath('old-mac'))!) as Header).id, c.machineId);

    store.stopAt = undefined;
    const next = s.ctx();
    Object.defineProperty(next, 'store', { value: store });
    assert.equal((await done(next)).machine, 'old-mac');
    assert.equal(config(s.file).machineId, c.machineId);
    assert.ok(store.files.has(INDEX));
});

test('prices: fetched when a day old and written after the sync, not again that day, never offline', async () => {
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' }, argv: [] });
    let fetched = 0;
    const fetch = async () => (fetched++, PAGE);
    const r = await done(s.ctx(), { fetch });
    assert.deepEqual([fetched, r.prices.note], [1, undefined]);
    const f = await files(s.data);
    assert.ok(f.has(pricesPath('pc')));
    const again = await done(s.ctx(), { fetch });
    assert.deepEqual([fetched, again.prices.write, again.written], [1, undefined, []]);

    const off = setup({ config: { machine: 'pc', machineId: 'id-pc' }, now: new Date('2026-09-20T00:00:00Z'), data: s.data });
    const o = await done(off.ctx(), { fetch });
    assert.deepEqual([fetched, o.prices.note], [1, 'offline']);
    assert.equal((await files(s.data)).get(pricesPath('pc')), f.get(pricesPath('pc')));
});

test('accounts: the folder\'s login with the user\'s settings, and accounts seen only in owner records', async () => {
    const claude = claudeDir({ 'a.jsonl': [owner('u-old'), call('1')] });
    const login = (uuid: string, organizationType: string) =>
        fs.writeFileSync(path.join(claude, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid, organizationType } }));
    const [OLD, NEW, ONLY] = [accountId('u-old'), accountId('u-new'), accountId('u-only')];
    const folder = path.basename(claude);
    const base = { machine: 'pc', machineId: 'id-pc' };
    login('u-old', 'claude_pro');
    const s = setup({ config: { ...base, accounts: { [OLD]: { name: 'Old' } } }, claude: [claude] });
    await done(s.ctx());
    assert.deepEqual(header(await files(s.data), 'pc').accounts, { [OLD]: { name: 'Old', plan: 'pro', folder } });

    // logged in to another account since; one session was owned by an account never logged in here
    login('u-new', 'claude_max');
    fs.writeFileSync(path.join(claude, 'projects', 'b.jsonl'), [owner('u-only', 's3'), call('3', { sessionId: 's3' })].map((l) => JSON.stringify(l)).join('\n'));
    const t = setup({ config: { ...base, accounts: { [NEW]: { price: 90 }, [OLD]: { price: 20 } } }, claude: [claude], data: s.data });
    await done(t.ctx());
    assert.deepEqual(header(await files(s.data), 'pc').accounts, {
        [NEW]: { plan: 'max5x', price: 90, folder },
        [OLD]: { name: 'Old', plan: 'pro', price: 20, folder }, // what was stored stays, the user's settings laid over it
        [ONLY]: { folder },
    });

    // a first run seeing an owner-only account
    const fresh = claudeDir({ 'a.jsonl': [owner('u-only'), call('1')] });
    const u = setup({ config: { machine: 'other', machineId: 'id-other' }, claude: [fresh] });
    await done(u.ctx());
    assert.deepEqual(header(await files(u.data), 'other').accounts![ONLY], { folder: path.basename(fresh) });
});

test('logins: a session first synced under one account that goes on under another splits at the next sync, and stays split', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1', { timestamp: '2026-09-10T10:00:00.000Z' })] });
    const folder = folderKey(claude);
    const login = (uuid: string) => fs.writeFileSync(path.join(claude, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid } }));
    const [A, B] = [accountId('u-a'), accountId('u-b')];
    const base = { config: { machine: 'pc', machineId: 'id-pc' }, claude: [claude] };
    login('u-a');
    const s = setup({ ...base, now: new Date('2026-09-10T12:00:00Z') });
    await done(s.ctx());
    // the first sync: its login from the folder's first call
    assert.deepEqual(header(await files(s.data), 'pc').logins, { [folder]: [{ at: '2026-09-10T10:00:00.000Z', account: A }] });

    login('u-b');
    fs.appendFileSync(path.join(claude, 'projects', 'a.jsonl'), JSON.stringify(call('2', { timestamp: '2026-09-10T14:00:00.000Z' })) + '\n');
    const split = async (now: string) => {
        await done(setup({ ...base, data: s.data, now: new Date(now) }).ctx());
        const f = await files(s.data);
        const rows = [...f].filter(([p]) => p.startsWith('machines/pc/2026-')).flatMap(([p, t]) => (decode(p, t) as { rows: Row[] }).rows);
        return { logins: header(f, 'pc').logins, rows: rows.map((r) => [r.ac, r.t[5]]).sort() };
    };
    const want = {
        logins: { [folder]: [{ at: '2026-09-10T10:00:00.000Z', account: A }, { at: '2026-09-10T14:00:00.000Z', account: B }] },
        rows: [[A, 1], [B, 1]],
    };
    assert.deepEqual(await split('2026-09-10T16:00:00Z'), want, 'from its first call after the sync before');
    assert.deepEqual(await split('2026-09-10T18:00:00Z'), want, 'the same login: nothing added, the split kept');
});

test('logins: a folder without a login starts no history; an account seen only in the history is described', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' }, claude: [claude] });
    await done(s.ctx());
    assert.ok(!('logins' in header(await files(s.data), 'pc')));

    // a header whose history names an account it does not describe: named by the folder's name in the key
    const folder = folderKey(claude);
    const store = folderStore(s.data);
    await syncArchive(store, {
        machine: 'pc', id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', logins: { [folder]: [{ at: '2026-09-01T00:00:00.000Z', account: 'aZ' }] },
        scan: async () => ({ rows: [], hourly: [], sessions: {}, limits: [] }),
    });
    await done(s.ctx());
    const h = header(await files(s.data), 'pc');
    assert.deepEqual(h.accounts!.aZ, { folder: path.basename(claude) });
    // the folder lost its login since: the history goes on with the folder's own account
    assert.equal(h.logins![folder]!.length, 2);
    assert.equal(h.logins![folder]![1]!.account[0], 'd');
});

test('logins: two Claude folders of one name keep a history each, under keys that hold no path; their history-only accounts named by the folder', async () => {
    const make = (uuid: string, id: string) => {
        const dir = path.join(tempDir(), '.claude');
        fs.cpSync(claudeDir({ 'a.jsonl': [call(id, { sessionId: `s-${id}` })] }), dir, { recursive: true });
        fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid } }));
        return dir;
    };
    const [x, y] = [make('u-x', '1'), make('u-y', '2')];
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' }, claude: [x, y] });
    await done(s.ctx());
    const text = (await files(s.data)).get(headerPath('pc'))!;
    const h = header(await files(s.data), 'pc');
    const keys = Object.keys(h.logins!).sort();
    assert.equal(keys.length, 2);
    for (const k of keys) assert.match(k, /^\.claude \([0-9a-f]{6}\)$/);
    assert.deepEqual(Object.values(h.logins!).map((l) => l[0]!.account).sort(), [accountId('u-x'), accountId('u-y')].sort());
    assert.ok(!text.includes(path.dirname(x)) && !text.includes(path.dirname(y)), 'no path in the header');
    // a history whose account the header does not describe: named by the folder, without the hash
    await syncArchive(folderStore(s.data), {
        machine: 'pc', id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', logins: { [keys[0]!]: [{ at: '2026-09-01T00:00:00.000Z', account: 'aZ' }] },
        scan: async () => ({ rows: [], hourly: [], sessions: {}, limits: [] }),
    });
    await done(s.ctx());
    assert.deepEqual(header(await files(s.data), 'pc').accounts!.aZ, { folder: '.claude' });
});

test('stored: session -> account only where the stored rows agree, in a map without a prototype', async () => {
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' } });
    const row = (s: string, d: string, ac?: string): Row => ({ d, p: 'app', s, m: 'claude-opus-5', t: new Array(T_LEN).fill(1), ...(ac && { ac }) });
    const rows = [row('s1', '2026-09-01', 'A'), row('s1', '2026-09-02', 'A'), row('s2', '2026-09-01', 'A'), row('s2', '2026-09-02', 'B'),
        row('s3', '2026-09-01'), row('s4', '2026-09-01', 'A'), row('s4', '2026-09-02'), row('constructor', '2026-09-01', 'C'),
        row('', '2026-09-01', 'D'), { ...row('x', '2026-09-01', 'E'), s: undefined as unknown as string }];
    await syncArchive(folderStore(s.data), {
        machine: 'pc', id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', scan: async () => ({ rows, hourly: [], sessions: {}, limits: [] }),
    });
    let stored: Record<string, string> | undefined;
    await done(s.ctx(), { scan: async (d, o) => ((stored = o.stored), scan(d, o)) });
    assert.equal(Object.getPrototypeOf(stored), null);
    assert.deepEqual({ ...stored }, { s1: 'A', constructor: 'C' });
});

test('a damaged own month stops the sync and nothing is written; another machine\'s is a problem for the reports', async () => {
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' }, claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    await done(s.ctx());
    const month = monthPath('pc', '2026-09');
    fs.writeFileSync(path.join(s.data, month), 'not a month');
    const before = await files(s.data);
    const text = fs.readFileSync(s.file, 'utf8');
    await assert.rejects(done(s.ctx()), kind('damaged', { file: month }));
    assert.deepEqual(await files(s.data), before);
    assert.equal(fs.readFileSync(s.file, 'utf8'), text);

    const t = setup({ config: { machine: 'desk', machineId: 'id-desk' }, claude: [claudeDir({ 'a.jsonl': [call('2', { sessionId: 's2' })] })], data: s.data });
    await done(t.ctx());
    const loaded = await loadAll(t.ctx(), BUNDLED);
    assert.deepEqual(loaded.problems, [{ file: month, kind: 'damaged' }]);
    assert.deepEqual(loaded.snaps.map((x) => x.machine), ['desk']);
    assert.equal(calls(loaded.rows), 1);
    assert.deepEqual([loaded.old, loaded.unknown.size, loaded.files.get(month)], [[], 0, 'not a month']);
    assert.ok(loaded.accounts instanceof Map);
});

test('message: every archive error, ssh with and without a hint, the config file, in the user\'s language', () => {
    const ctx = setup().ctx();
    const A = (k: ArchiveError['kind'], where: { file?: string; machine?: string }) => message(new ArchiveError(k, where), ctx);
    const file = 'machines/pc/2026-09.cc-cost';
    assert.equal(A('damaged', { file }), `${file} cannot be read: it is damaged or was cut off. Restore it from the sync service's history, or remove it.`);
    assert.match(A('path', { file }), /^machines\/pc\/2026-09\.cc-cost holds the data of another file/);
    assert.match(A('shape', { file }), /^machines\/pc\/2026-09\.cc-cost is not in the form cc-cost writes/);
    assert.match(A('missing', { file }), /^machines\/pc\/2026-09\.cc-cost is listed but not in the data folder/);
    assert.match(A('readback', { file }), /^machines\/pc\/2026-09\.cc-cost changed while cc-cost was writing it/);
    assert.match(A('readback', { machine: 'pc' }), /^pc changed while/);
    assert.equal(A('id', { machine: 'pc' }), 'Another machine already syncs as "pc". Give this one another name: cc-cost config set machine <name>');
    assert.match(A('exists', { machine: 'pc' }), /already has a machine named "pc".*cc-cost forget pc$/);
    assert.equal(A('unknown', { machine: 'pc' }), 'The data folder has no machine named "pc".');
    assert.match(A('unknown', { machine: 'index' }), /^"index" cannot name a machine/);
    assert.equal(message(new ConfigError('/x/config.json'), ctx), '/x/config.json is not a valid config file. Fix it, or remove it to start again from the defaults.');
    const tr = setup({ argv: ['--lang', 'tr'] }).ctx();
    assert.equal(message(new ArchiveError('unknown', { machine: 'pc' }), tr), 'Veri klasöründe "pc" adlı bir makine yok.');

    const home = tempDir('cc-cost-home-');
    const io: Io = {
        out() {}, err() {}, env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') }, platform: 'linux', now: () => NOW,
        interactive: false, color: false, input: {} as Io['input'], output: {} as Io['output'],
    };
    saveConfig(configFile(io.env, 'linux'), { remote: 'pi@host:cc-cost' });
    const remote = createContext([], io);
    assert.equal(message(new SshError(255, 'ssh: connect to host host port 22: Connection refused'), remote),
        'could not reach pi@host:cc-cost: ssh: connect to host host port 22: Connection refused\n  ' + remote.t.sshHint.refused);
    assert.equal(message(new SshError(1, 'mkdir: permission denied'), remote), 'could not reach pi@host:cc-cost: mkdir: permission denied');
});

test('2.0\'s pricing.json, the newest table: a sync copies it for the page, its overrides too; cc-cost pricing writes nothing', async () => {
    const old = { date: '2026-09-12T08:00:00Z', source: 'https://example.com/pricing', models: { 'claude-opus-5': [4, 4, 4, 4, 4] }, fast: {}, overrides: { x: [1, 2, 3, 4, 5] } };
    const s = setup({ config: { machine: 'pc', machineId: 'id-pc' } });
    fs.writeFileSync(path.join(s.data, OLD_PRICING), JSON.stringify(old));
    assert.equal(await pricing(s.ctx(), { fetch: noFetch }), 0);
    assert.deepEqual([...(await files(s.data)).keys()], [OLD_PRICING]);
    await done(s.ctx());
    const f = await files(s.data);
    const { overrides, ...table } = old;
    assert.deepEqual(decode(pricesPath('pc'), f.get(pricesPath('pc'))!), table);
    assert.deepEqual(decode(OVERRIDES, f.get(OVERRIDES)!), { overrides });
    assert.equal(header(f, 'pc').pricing, true, 'the header written in the run that carried it');
    // pricing.cc-cost deleted while pricing.json stays: the next sync brings it back, and the page prices as the CLI
    fs.rmSync(path.join(s.data, OVERRIDES));
    await done(s.ctx());
    const again = await files(s.data);
    assert.deepEqual(decode(OVERRIDES, again.get(OVERRIDES)!), { overrides });
    assert.equal(header(again, 'pc').pricing, true);
    assert.equal(again.get(pricesPath('pc')), f.get(pricesPath('pc')));
    const page = chooseTable([decode(pricesPath('pc'), again.get(pricesPath('pc'))!)], decode(OVERRIDES, again.get(OVERRIDES)!), NOW).table;
    assert.deepEqual(page, (await loadPrices(again, { machine: 'pc', now: NOW, offline: true })).table);
});
