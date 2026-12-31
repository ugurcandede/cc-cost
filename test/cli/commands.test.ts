import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { mock, test } from 'node:test';
import { ArchiveError, encode, headerPath, INDEX, monthPath, OVERRIDES, pricesPath } from '../../src/archive/files.ts';
import { config } from '../../src/cli/commands/config.ts';
import { loadConfig, saveConfig, type Config } from '../../src/cli/config.ts';
import { createContext, type Io } from '../../src/cli/context.ts';
import { lockFile, syncThisMachine } from '../../src/cli/data.ts';
import { PRICING_URL } from '../../src/core/pricing.ts';
import { en } from '../../src/i18n/en.ts';
import { fill, LANGS } from '../../src/i18n/index.ts';
import { tr } from '../../src/i18n/tr.ts';
import { accountId } from '../../src/scan/accounts.ts';
import { shortDate } from '../../src/cli/format.ts';
import { installHook } from '../../src/setup/hook.ts';
import { systemdUnits, type Runner } from '../../src/setup/schedule.ts';
import type { RunResult } from '../../src/store/ssh.ts';
import { memoryStore } from '../archive/memory.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { cli, data20, NOW, snapshot, world, type World } from './harness.ts';

const PAGE = fs.readFileSync(new URL('../fixtures/pricing-2026-12-19.md', import.meta.url), 'utf8');
const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
const offline = fill(en.pricesFallback, { reason: en.priceNote.offline, source: 'bundled', date: '2026-12-31' });
const at = (dir: string, file: string) => path.join(dir, ...file.split('/'));
const refused = 'ssh: connect to host host port 22: Connection refused';
const down = async (): Promise<RunResult> => ({ status: 255, stdout: Buffer.alloc(0), stderr: refused });
const unreachable = fill(en.remoteFailed, { remote: 'pi@host:data', reason: refused }) + '\n  ' + en.sshHint.refused;
const text = (file: string) => fs.readFileSync(file, 'utf8');

// A world whose machine test-host has synced one call
async function synced(more: Config = {}) {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    if (Object.keys(more).length) saveConfig(w.file, { ...loadConfig(w.file).config, ...more });
    return w;
}

// The daily schedule as systemd holds it, running `r`
function schedule(w: World, r: Runner) {
    const dir = path.join(w.env.XDG_CONFIG_HOME!, 'systemd', 'user');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cc-cost-test.service'), systemdUnits(r).service);
    fs.writeFileSync(path.join(dir, 'cc-cost-test.timer'), systemdUnits(r).timer);
}

// --- pricing ---

test('pricing: the table in use and where it comes from; --json the table itself; --quiet nothing', async () => {
    const w = world();
    const r = await cli(w, ['pricing', '--offline']);
    assert.equal(r.code, 0);
    const lines = r.out.split('\n');
    assert.equal(lines[0], 'Prices ($/MTok)');
    assert.match(lines[1]!, /^Model +Input +Write 5m +Write 1h +Read +Output$/);
    // numbers right-aligned under their heads
    assert.equal(lines[1]!.length, lines.find((l) => l.startsWith('claude-opus-5 '))!.length);
    assert.ok(lines.some((l) => /^claude-opus-5 +5 +6\.25 +10 +0\.5 +25$/.test(l)), r.out);
    assert.ok(lines.some((l) => /^claude-opus-5-fast +10 +12\.5 +20 +1 +50$/.test(l)), r.out);
    assert.ok(r.out.endsWith('\n\n' + offline), r.out);
    const json = JSON.parse((await cli(w, ['pricing', '--json', '--offline'])).out);
    assert.equal(json.source, 'bundled');
    assert.deepEqual(json.models['claude-opus-5'], [5, 6.25, 10, 0.5, 25]);
    assert.deepEqual(await cli(w, ['pricing', '--offline', '--quiet']), { code: 0, out: '', err: '' });
    assert.deepEqual(fs.readdirSync(w.data), [], 'nothing written');
    // the bundled prices in the language's words
    const turkish = (await cli(w, ['pricing', '--offline', '--lang', 'tr'])).out;
    assert.ok(turkish.endsWith(fill(tr.pricesFallback, { reason: tr.priceNote.offline, source: 'paketle gelen', date: '2026-12-31' })), turkish);
    assert.match(turkish, /^Fiyatlar \(\$\/MTok\)\nModel +Girdi +Yazma 5dk +Yazma 1sa +Okuma +Çıktı\n/);
    assert.ok((await cli(w, ['status', '--lang', 'tr'])).out.includes('paketle gelen, 31 Ara'));
});

test('pricing --refresh: the page fetched again and saved as this machine\'s prices; before the first sync, not saved', async () => {
    const fetched: string[] = [];
    const fetch = async (url: string) => (fetched.push(url), PAGE);
    const fresh = world();
    // a page by its host, as the dashboard shows it
    const live = fill(en.pricesLive, { source: 'platform.claude.com', date: '2026-09-12' });
    const first = await cli(fresh, ['pricing', '--refresh'], { deps: { fetch } });
    assert.ok(first.out.endsWith('\n\n' + live), first.out);
    assert.deepEqual(fs.readdirSync(fresh.data), [], 'no machine to save it under');

    const w = await synced();
    assert.ok((await cli(w, ['pricing', '--refresh'], { deps: { fetch } })).out.endsWith(live));
    assert.ok(fs.existsSync(at(w.data, pricesPath('test-host'))));
    assert.deepEqual(fetched, [PRICING_URL, PRICING_URL]);
    // a day-old table is fresh: no fetch without --refresh
    assert.ok((await cli(w, ['pricing'], { deps: { fetch } })).out.endsWith(live));
    assert.equal(fetched.length, 2);
});

test('pricing: a failed fetch, and own prices that do not read, are said', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.data, OVERRIDES), 'cut off');
    const r = await cli(w, ['pricing', '--refresh'], { deps: { fetch: async () => Promise.reject(new Error('HTTP 503')) } });
    assert.ok(r.out.endsWith(fill(en.pricesFallback, { reason: 'HTTP 503', source: 'bundled', date: '2026-12-31' }) + '\n' + en.badOverrides), r.out);
});

test('pricing with an unreachable server: ssh\'s message and exit 1', async () => {
    const w = world({ config: { remote: 'pi@host:data' }, data: '' });
    assert.deepEqual(await cli(w, ['pricing', '--offline'], { deps: { runner: down } }), { code: 1, out: '', err: unreachable });
});

// --- status ---

test('status --json: 2.0\'s fields, the machine id, the machines on the 2.0 form and the archive\'s problems', async () => {
    const empty = world();
    const fresh = JSON.parse((await cli(empty, ['status', '--json'])).out);
    assert.deepEqual(fresh, {
        version: pkg.version, config: empty.file, syncDir: empty.data, remote: '', machine: null, machineId: null, machines: [], old: [],
        problems: [], claudeDirs: [], accounts: [], retentionDays: 30, schedule: false, hook: false,
        scheduleVersion: null, hookVersion: null, scheduleThis: false, hookThis: false, prices: { source: 'bundled', date: '2026-12-31' },
        analytics: { on: false, reason: 'ci' },
    });

    const other = claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s', timestamp: '2026-09-05T10:00:00.000Z' })] });
    const claude = claudeDir({ 'a.jsonl': [call('1'), call('2', { timestamp: '2026-09-11T10:00:00.000Z' })] });
    const w = world({ claude: [claude], data: await data20('old-pc', other) });
    await cli(w, ['sync', '--offline']);
    fs.writeFileSync(at(w.data, headerPath('broken')), 'cut off');
    const s = JSON.parse((await cli(w, ['status', '--json'])).out);
    const { machine, machineId } = loadConfig(w.file).config;
    assert.equal(s.machine, machine);
    assert.equal(s.machineId, machineId);
    assert.match(s.machineId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(s.machines.map((m: { name: string; days: number }) => [m.name, m.days]), [['old-pc', 1], ['test-host', 2]]);
    assert.deepEqual(s.old, ['old-pc']);
    assert.deepEqual(s.problems, [{ file: headerPath('broken'), kind: 'damaged' }]);
    assert.deepEqual(s.claudeDirs, [claude]);
    assert.equal(s.accounts.length, 1);
});

test('status: one line per setting, the machines, accounts and plans, the schedule and the hook', async () => {
    const plain = claudeDir({ 'a.jsonl': [call('1')] });
    const logins = [
        { organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' }, // Max 5x, from the login
        { organizationType: 'claude_team' }, // Team Standard beta
        {}, // given a plan here: sponsored
        {}, // given a price only
        {}, // given a plan key from elsewhere, and a price
    ].map((o, i) => {
        const dir = claudeDir({});
        fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `u${i}`, ...o } }));
        return dir;
    });
    const w = world({ claude: [plain, plain, ...logins] });
    await cli(w, ['sync', '--offline']);
    const ids = (JSON.parse((await cli(w, ['status', '--json'])).out) as { accounts: unknown[] }).accounts;
    assert.equal(ids.length, 6, 'a folder read twice counts once');
    const { config: c } = loadConfig(w.file);
    const id = (i: number) => accountId(`u${i}`);
    saveConfig(w.file, { ...c, accounts: { [id(2)]: { name: 'Sponsored', plan: 'free' }, [id(3)]: { price: 30 }, [id(4)]: { plan: 'enterprise', price: 60 } } });
    // the schedule running this installation, and its hook in one account's folder only
    const self = { node: '/usr/bin/node', script: path.join(w.home, 'src', 'cli', 'bin.ts') };
    schedule(w, self);
    installHook(self, path.join(plain, 'settings.json'));

    const r = await cli(w, ['status']);
    assert.equal(r.code, 0);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const updated = shortDate(NOW.toISOString(), NOW, en, zone);
    const lines = r.out.split('\n');
    const row = (label: string) => lines.find((l) => l.startsWith(label.padEnd(19) + '  '))?.slice(21);
    assert.equal(row(en.status.version), pkg.version);
    assert.equal(row(en.status.config), path.join('~', 'xdg', 'cc-cost', 'config.json'));
    assert.equal(row(en.status.syncDir), w.data);
    assert.equal(row(en.status.remote), en.status.none);
    assert.equal(row(en.status.machine), 'test-host');
    assert.equal(row(en.status.machineId), loadConfig(w.file).config.machineId);
    assert.equal(row(en.status.machines), fill(en.status.machineLine, { name: 'test-host', updated, days: 1 }));
    assert.equal(row(en.status.old), undefined, 'no machine on the 2.0 form, no line');
    assert.equal(row(en.status.problems), undefined);
    assert.equal(row(en.status.claudeDirs), plain);
    const accounts = r.out.slice(r.out.indexOf(en.status.accounts)).split('\n').slice(0, 6).map((l) => l.slice(21));
    assert.deepEqual(accounts, [`${path.basename(plain)}: –`, `${path.basename(logins[0]!)}: Max 5x`,
        `${path.basename(logins[1]!)}: Team Standard beta`, 'Sponsored: Sponsored / free', `${path.basename(logins[3]!)}: $30`,
        `${path.basename(logins[4]!)}: enterprise · $60`]);
    assert.equal(row(en.status.retention), fill(en.status.retentionValue, { n: 30 }));
    assert.equal(row(en.status.scheduler), '✓ ' + en.status.yes);
    assert.equal(row(en.status.hook), '✗ ' + en.status.no, 'every account needs the hook');
    assert.equal(row(en.status.prices), 'bundled, 31 Dec');
    assert.equal(row(en.status.analytics), `${en.analytics.off} (${en.analytics.why.ci})`);
    assert.deepEqual(await cli(w, ['status', '--quiet']), { code: 0, out: '', err: '' });

    // in color, the marks are green and red; in Turkish, the labels and the date are
    const colored = (await cli(w, ['status'], { io: { color: true } })).out;
    assert.ok(colored.includes('\x1b[32m✓ \x1b[39m' + en.status.yes) && colored.includes('\x1b[31m✗ \x1b[39m' + en.status.no));
    const turkish = (await cli(w, ['status', '--lang', 'tr'])).out;
    assert.ok(turkish.includes(tr.status.machineId), turkish);
    assert.ok(turkish.includes(fill(tr.status.machineLine, { name: 'test-host', updated: shortDate(NOW.toISOString(), NOW, tr, zone), days: 1 })), turkish);
});

test('status: the schedule and the hook installed only when they run this installation; else which cc-cost they run, and from where', async () => {
    const dirs = [claudeDir({}), claudeDir({})];
    const w = world({ claude: dirs });
    const settings = (i: number) => path.join(dirs[i]!, 'settings.json');
    // a package's script, with its package.json
    const pkg = (root: string, version: string) => {
        fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }));
        fs.writeFileSync(path.join(root, 'dist', 'cli.js'), '');
        return path.join(root, 'dist', 'cli.js');
    };
    const old = pkg(path.join(w.home, 'old', 'cc-cost'), '2.0.0');
    const other = pkg(path.join(w.home, 'other'), '3.1.0');
    const node = process.execPath;
    schedule(w, { node, script: old });
    for (const i of [0, 1]) installHook({ node, script: other }, settings(i));
    const shown = async (self?: Runner) => {
        const opts = self ? { deps: { self } } : {};
        const lines = (await cli(w, ['status'], opts)).out.split('\n');
        const row = (label: string) => lines.find((l) => l.startsWith(label.padEnd(19) + '  '))?.slice(21);
        const s = JSON.parse((await cli(w, ['status', '--json'], opts)).out);
        return [row(en.status.scheduler), row(en.status.hook), s.schedule, s.hook, s.scheduleVersion, s.hookVersion, s.scheduleThis, s.hookThis];
    };
    assert.deepEqual(await shown(), [
        `✗ runs cc-cost 2.0.0 (${path.join('~', 'old', 'cc-cost')})`, `✗ runs another copy (${path.join('~', 'other')})`, true, true, '2.0.0', '3.1.0', false, false,
    ]);
    // this installation, one hook by a link to its folder
    const link = path.join(w.home, 'link');
    fs.symlinkSync(path.join(w.home, 'other'), link, 'junction');
    installHook({ node, script: path.join(link, 'dist', 'cli.js') }, settings(0));
    const self = { node, script: other };
    assert.deepEqual((await shown(self)).slice(1), ['✓ installed', true, true, '2.0.0', '3.1.0', false, true]);
    // an account without the hook (its settings.json does not parse); a schedule cc-cost did not write
    fs.writeFileSync(settings(1), '{ cut off');
    fs.rmSync(path.join(w.env.XDG_CONFIG_HOME!, 'systemd', 'user', 'cc-cost-test.service'));
    assert.deepEqual(await shown(self), ['✗ runs another copy', '✗ not installed', true, false, null, null, false, false]);
    // in Turkish
    const turkish = (await cli(w, ['status', '--lang', 'tr'], { deps: { self } })).out;
    assert.ok(turkish.includes('✗ ' + tr.status.other) && turkish.includes('✗ ' + tr.status.no), turkish);
    schedule(w, { node, script: old });
    assert.ok((await cli(w, ['status', '--lang', 'tr'])).out.includes(`✗ cc-cost 2.0.0 çalıştırıyor (${path.join('~', 'old', 'cc-cost')})`));
    // a script with no package.json above it: its own path
    const bare = path.join(w.home, 'bare', 'cli.js');
    fs.mkdirSync(path.dirname(bare));
    fs.writeFileSync(bare, '');
    schedule(w, { node, script: bare });
    assert.equal((await shown())[0], `✗ runs another copy (${path.join('~', 'bare', 'cli.js')})`);
});

test('status on Windows: paths under USERPROFILE with ~', async () => {
    const w = world();
    w.env.HOME = path.join(tempDir(), 'not-home');
    const exec = () => ({ status: 1, stdout: '', stderr: '' }); // no task in Task Scheduler
    const r = await cli(w, ['status'], { io: { platform: 'win32' }, deps: { exec } });
    assert.match(r.out, new RegExp(`\\n${en.status.config} +${path.join('~', 'AppData', 'cc-cost', 'config.json').replace(/[\\.]/g, '\\$&')} \\(–\\)\\n`), r.out);
});

test('status: an account named in the archive (a header) shows that name; before the first sync, the login\'s account', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')] });
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u9', organizationType: 'claude_pro' } }));
    const w = world({ claude: [dir] });
    const before = JSON.parse((await cli(w, ['status', '--json'])).out);
    assert.deepEqual([before.machine, before.accounts], [null, [{ name: path.basename(dir), plan: 'pro', price: 20 }]]);
    saveConfig(w.file, { accounts: { [accountId('u9')]: { name: 'Work' } } });
    await cli(w, ['sync', '--offline']);
    const { accounts: _, ...rest } = loadConfig(w.file).config;
    saveConfig(w.file, rest);
    const s = JSON.parse((await cli(w, ['status', '--json'])).out);
    assert.deepEqual(s.accounts, [{ name: 'Work', plan: 'pro', price: 20 }]);
});

test('status: machines on the 2.0 form, the archive\'s problems, a machine never updated, nothing configured', async () => {
    const data = await data20('old-pc', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] }));
    fs.writeFileSync(path.join(data, 'pc.json'), JSON.stringify({ host: 'mjs', days: { '2026-01-02': { 'claude-opus-5': [1, 1, 1, 1, 1, 1] } } }));
    fs.writeFileSync(at(data, headerPath('broken')), 'cut off');
    const w = world({ data });
    const r = await cli(w, ['status']);
    const lines = r.out.split('\n');
    const at21 = (label: string) => lines.findIndex((l) => l.startsWith(label.padEnd(19) + '  '));
    assert.equal(lines[at21(en.status.config)]!.slice(21), path.join('~', 'xdg', 'cc-cost', 'config.json') + ' (–)', 'no config file yet');
    assert.equal(lines[at21(en.status.machine)]!.slice(21), '–');
    assert.equal(lines[at21(en.status.machineId)]!.slice(21), '–');
    assert.equal(lines[at21(en.status.machines)]!.slice(21), fill(en.status.machineLine, { name: 'mjs', updated: '–', days: 1 }));
    assert.equal(lines[at21(en.status.old)]!.slice(21), 'mjs, old-pc');
    assert.equal(lines[at21(en.status.problems)]!.slice(21), fill(en.archiveError.damaged, { file: headerPath('broken') }));
    assert.equal(lines[at21(en.status.claudeDirs)]!.slice(21), en.status.none);
    assert.equal(lines[at21(en.status.accounts)]!.slice(21), en.status.none);
});

test('status with the server down: ssh\'s message on stderr, the rest printed, exit 0; config reads no store', async () => {
    const w = world({ config: { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk' }, data: '' });
    let calls = 0;
    const runner = async () => (calls++, down());
    const r = await cli(w, ['status', '--json'], { deps: { runner } });
    assert.equal(r.code, 0);
    assert.equal(r.err, unreachable);
    const s = JSON.parse(r.out);
    assert.equal(s.remote, 'pi@host:data');
    assert.equal(s.syncDir, '');
    assert.deepEqual(s.machines, []);
    assert.equal(s.machine, 'desk');
    const lines = await cli(w, ['status'], { deps: { runner } });
    assert.equal(lines.code, 0);
    assert.match(lines.out, /ssh server +pi@host:data\n/);

    calls = 0;
    const shown = await cli(w, ['config'], { deps: { runner } });
    assert.equal(shown.code, 0);
    assert.equal(calls, 0, 'config reads no store');
    assert.equal(await cli(w, ['config', 'set', 'lang', 'tr'], { deps: { runner } }).then((r) => r.code), 0);
    assert.equal(calls, 0);
});

test('status, config and config set with a remote that does not parse: its message on stderr, the rest printed, exit 0', async () => {
    const w = world({ config: { remote: 'nohost', machine: 'desk', machineId: 'id-desk' }, data: '' });
    const runner = async () => assert.fail('no ssh for an address that does not parse');
    const bad = fill(en.setup.remoteInvalid, { remote: 'nohost' });
    const r = await cli(w, ['status', '--json'], { deps: { runner } });
    assert.deepEqual([r.code, r.err], [0, bad]);
    const s = JSON.parse(r.out);
    assert.deepEqual([s.remote, s.machine, s.machines], ['nohost', 'desk', []]);
    const shown = await cli(w, ['config'], { deps: { runner } });
    assert.deepEqual([shown.code, shown.err, JSON.parse(shown.out.split('\n').slice(1).join('\n')).remote], [0, '', 'nohost']);
    // a rename reads the data: refused, the config unchanged
    const before = text(w.file);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'pc'], { deps: { runner } }), { code: 1, out: '', err: bad });
    assert.equal(text(w.file), before);
    // a new server: its data cannot be read to move it, unless --no-move
    assert.deepEqual(await cli(w, ['config', 'set', 'remote', 'pi@host:data'], { deps: { runner } }), { code: 1, out: '', err: fill(en.move.unreachable, { reason: bad }) });
    assert.equal(text(w.file), before);
    assert.deepEqual(await cli(w, ['config', 'set', 'remote', 'pi@host:data', '--no-move'], { deps: { runner } }),
        { code: 0, out: fill(en.move.noMove, { machine: 'desk', from: 'nohost' }) + '\nremote = pi@host:data', err: '' });
    assert.equal(loadConfig(w.file).config.remote, 'pi@host:data');
});

test('status: any other failure of the store is thrown', async () => {
    const w = world({ config: { remote: 'pi@host:data' }, data: '' });
    await assert.rejects(cli(w, ['status'], { deps: { runner: () => Promise.reject(new Error('boom')) } }), /boom/);
});

// --- config ---

test('config: the config file, then the settings as JSON, with --json or without a terminal (in one, the menu)', async () => {
    const w = world({ config: { machine: 'desk', lang: 'tr' } });
    for (const [opts, argvs] of [[{}, [['config'], ['config', '--json'], ['config', 'show']]], [{ io: { interactive: true } }, [['config', '--json']]]] as const) {
        for (const argv of argvs) {
            const r = await cli(w, argv, opts);
            assert.equal(r.code, 0);
            const [first, ...rest] = r.out.split('\n');
            assert.equal(first, fill(tr.configFile, { file: w.file }));
            const json = JSON.parse(rest.join('\n'));
            assert.equal(json.syncDir, w.data);
            assert.equal(json.machine, 'desk');
            assert.equal(json.lang, 'tr');
            assert.deepEqual(json.languages, Object.keys(LANGS));
        }
    }
    assert.deepEqual(await cli(w, ['config', '--quiet']), { code: 0, out: '', err: '' });
    assert.deepEqual(fs.readdirSync(w.data), []);
});

test('config set: 2.0\'s checks, a message and exit 1 for a bad value; the config unchanged', async () => {
    const w = world({ config: { lang: 'en' } });
    const before = text(w.file);
    const bad = async (key: string, value: string | undefined, err: string) =>
        assert.deepEqual(await cli(w, ['config', 'set', key, ...(value === undefined ? [] : [value])]), { code: 1, out: '', err }, `${key} ${value}`);
    const keys = 'syncDir, machine, lang, timezone, plan, anonymizeProjects, claudeDirs, remote, reportPort, reportToken, analytics';
    await bad('nope', 'x', fill(en.configUnknownKey, { key: 'nope', keys }));
    assert.deepEqual(await cli(w, ['config', 'set']), { code: 1, out: '', err: fill(en.configUnknownKey, { key: '', keys }) });
    await bad('lang', 'xx', fill(en.configCheck.lang, { value: 'xx', list: 'en, tr' }));
    await bad('lang', 'toString', fill(en.configCheck.lang, { value: 'toString', list: 'en, tr' }));
    await bad('plan', 'gold', fill(en.configCheck.plan, { value: 'gold', list: 'pro, max5x, max20x, teamStandard, teamPremium' }));
    await bad('timezone', 'Mars/Base', fill(en.configCheck.timezone, { value: 'Mars/Base' }));
    await bad('remote', 'pi@host:2222:cc-cost', fill(en.setup.remotePort, { remote: 'pi@host:2222:cc-cost' }));
    await bad('remote', 'nohost', fill(en.setup.remoteInvalid, { remote: 'nohost' }));
    await bad('machine', 'work/pc', fill(en.configCheck.machine, { value: 'work/pc' }));
    await bad('machine', 'index', fill(en.configCheck.machine, { value: 'index' }));
    await bad('machine', 'Backup', fill(en.configCheck.machine, { value: 'Backup' }));
    assert.ok(en.configCheck.machine.endsWith('and not "index" or "backup"'));
    await bad('machine', undefined, fill(en.configCheck.machine, { value: '' }));
    await bad('syncDir', '', en.configCheck.syncDir);
    await bad('syncDir', undefined, en.configCheck.syncDir);
    for (const value of ['yes', 'TRUE', '1', ''])
        await bad('anonymizeProjects', value, fill(en.configCheck.anonymizeProjects, { value, list: 'true, false' }));
    for (const value of ['0', '65536', '80.5', '1e3', 'http', ''])
        await bad('reportPort', value, fill(en.configCheck.reportPort, { value }));
    await bad('reportToken', 'mine', en.configCheck.reportToken);
    for (const value of ['yes', 'TRUE', '0', ''])
        await bad('analytics', value, fill(en.configCheck.analytics, { value, list: 'true, false' }));
    assert.equal(text(w.file), before);
});

test('config set: each key saved, and said as key = value', async () => {
    const w = world();
    const set = async (key: string, value: string, shown: string) =>
        assert.deepEqual(await cli(w, ['config', 'set', key, value]), { code: 0, out: `${key} = ${shown}`, err: '' }, key);
    await set('lang', 'tr', 'tr');
    await set('plan', 'pro', 'pro');
    await set('timezone', 'Europe/Istanbul', 'Europe/Istanbul');
    await set('remote', 'pi@host:cc-cost', 'pi@host:cc-cost');
    await set('remote', '', '');
    await set('anonymizeProjects', 'true', 'true');
    await set('anonymizeProjects', 'false', 'false');
    await set('syncDir', path.join(w.home, 'a', '..', 'data'), path.join(w.home, 'data'));
    await set('claudeDirs', `~/one, ${path.join(w.home, 'two')}`, `${path.join(w.home, 'one')},${path.join(w.home, 'two')}`);
    await set('machine', 'Work PC', 'Work PC');
    await set('reportPort', '8080', '8080');
    assert.deepEqual(loadConfig(w.file).config, {
        lang: 'tr', plan: 'pro', timezone: 'Europe/Istanbul', remote: '', anonymizeProjects: false, syncDir: path.join(w.home, 'data'),
        claudeDirs: [path.join(w.home, 'one'), path.join(w.home, 'two')], machine: 'Work PC', reportPort: 8080,
    });
    assert.deepEqual(await cli(w, ['config', 'set', 'lang', 'en', '--quiet']), { code: 0, out: '', err: '' });
    assert.equal(loadConfig(w.file).config.lang, 'en');
});

// --- rename ---

test('config set machine: the files move to the new name, the id stays, and no lock or marker is left', async () => {
    const w = await synced();
    const { machineId } = loadConfig(w.file).config;
    const r = await cli(w, ['config', 'set', 'machine', 'desk', '--offline']);
    assert.deepEqual(r, { code: 0, out: 'machine = desk', err: '' });
    const { config: c } = loadConfig(w.file);
    assert.equal(c.machine, 'desk');
    assert.equal(c.machineId, machineId);
    assert.equal('renaming' in c, false);
    assert.equal(fs.existsSync(lockFile(createContext([], ioOf(w)), 'rename')), false);
    assert.deepEqual(Object.keys(snapshot(w.data)).map((f) => f.replace(/\\/g, '/')).sort(), [INDEX, headerPath('desk'), monthPath('desk', '2026-09')].sort());
    const machines = JSON.parse((await cli(w, ['machines', '--json', '--offline'])).out).machines;
    assert.deepEqual(machines.map((m: { machine: string }) => m.machine), ['desk'], 'counted once, under the new name');
});

// An io for a context made here, as the harness makes it
function ioOf(w: World): Io {
    return { out: () => {}, err: () => {}, env: w.env, platform: 'linux', now: () => NOW, interactive: false, color: false, input: undefined!, output: undefined! };
}
const contextOn = (w: World, argv: string[], store: ReturnType<typeof memoryStore>) => ({ ...createContext(argv, ioOf(w)), store });
const hostname = () => 'test-host';

test('config set machine: rename.lock and the marker are there while the files move, and gone after', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const store = memoryStore();
    await syncThisMachine(contextOn(w, ['sync', '--offline'], store), { hostname });
    const lock = lockFile(createContext([], ioOf(w)), 'rename');
    const seen: unknown[] = [];
    const write = store.write;
    store.write = async (files) => {
        seen.push([fs.existsSync(lock), loadConfig(w.file).config.renaming]);
        return write(files);
    };
    assert.equal(await config(contextOn(w, ['config', 'set', 'machine', 'desk'], store)), 0);
    assert.deepEqual(seen, [[true, { from: 'test-host', to: 'desk' }]]);
    assert.equal(fs.existsSync(lock), false);
    assert.equal('renaming' in loadConfig(w.file).config, false);
});

test('config set machine: a run cut off after the files moved leaves the marker; the next sync finishes the rename', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const store = memoryStore();
    await syncThisMachine(contextOn(w, ['sync', '--offline'], store), { hostname });
    const { machineId } = loadConfig(w.file).config;
    const remove = store.remove;
    store.remove = async (paths) => {
        await remove(paths);
        if (paths.includes(headerPath('test-host'))) throw new Error('cut off');
    };
    await assert.rejects(config(contextOn(w, ['config', 'set', 'machine', 'desk'], store)), /cut off/);
    const cut = loadConfig(w.file).config;
    assert.deepEqual([cut.machine, cut.renaming], ['test-host', { from: 'test-host', to: 'desk' }]);
    assert.equal(fs.existsSync(lockFile(createContext([], ioOf(w)), 'rename')), false, 'the lock is removed in any case');

    store.remove = remove;
    const r = await syncThisMachine(contextOn(w, ['sync', '--offline'], store), { hostname });
    assert.equal(r.skipped, undefined);
    assert.equal((r as { machine: string }).machine, 'desk');
    const after = loadConfig(w.file).config;
    assert.deepEqual([after.machine, after.machineId, 'renaming' in after], ['desk', machineId, false]);
    assert.deepEqual([...store.files.keys()].filter((f) => f.includes('test-host')), []);
    assert.ok(store.files.has(headerPath('desk')));
});

test('config set machine with a rename cut off earlier: that one is finished first, then the new one runs from its name', async () => {
    const names = (w: World) => [...new Set(Object.keys(snapshot(w.data)).map((f) => /^machines[\\/]([^\\/.]+)/.exec(f)?.[1]).filter((n) => n && n !== 'index'))];
    // cut off before any file moved: the marker alone
    const w = await synced();
    const { machineId } = loadConfig(w.file).config;
    saveConfig(w.file, { ...loadConfig(w.file).config, renaming: { from: 'test-host', to: 'mid' } });
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'desk', machineId });
    assert.deepEqual(names(w), ['desk']);
    assert.equal(fs.existsSync(path.join(w.configDir, 'rename.lock')), false);

    // cut off after the files moved: the config still names the old one
    const moved = await synced();
    assert.equal((await cli(moved, ['config', 'set', 'machine', 'mid'])).code, 0);
    saveConfig(moved.file, { ...loadConfig(moved.file).config, machine: 'test-host', renaming: { from: 'test-host', to: 'mid' } });
    assert.equal((await cli(moved, ['config', 'set', 'machine', 'desk'])).code, 0);
    assert.deepEqual([loadConfig(moved.file).config.machine, 'renaming' in loadConfig(moved.file).config], ['desk', false]);
    assert.deepEqual(names(moved), ['desk']);

    // the new name is the one the cut-off rename was going to
    const same = await synced();
    saveConfig(same.file, { ...loadConfig(same.file).config, renaming: { from: 'test-host', to: 'mid' } });
    assert.deepEqual(await cli(same, ['config', 'set', 'machine', 'mid']), { code: 0, out: 'machine = mid', err: '' });
    assert.deepEqual([loadConfig(same.file).config.machine, 'renaming' in loadConfig(same.file).config], ['mid', false]);
    assert.deepEqual(names(same), ['mid']);
});

test('config set machine: refused while another rename runs, its lock left alone; a lock over 10 minutes old is from a run cut off', async () => {
    const w = await synced();
    const before = text(w.file);
    const lock = path.join(w.configDir, 'rename.lock');
    const taken = new Date(NOW.getTime() - 9 * 60_000).toISOString();
    fs.writeFileSync(lock, taken);
    for (const name of ['desk', 'test-host']) {
        assert.deepEqual(await cli(w, ['config', 'set', 'machine', name]), { code: 1, out: '', err: en.renameBusy }, name);
        assert.equal(text(w.file), before);
        assert.equal(text(lock), taken, 'the other run\'s lock');
    }
    fs.writeFileSync(lock, new Date(NOW.getTime() - 11 * 60_000).toISOString());
    assert.equal((await cli(w, ['config', 'set', 'machine', 'desk'])).code, 0);
    assert.equal(loadConfig(w.file).config.machine, 'desk');
    assert.equal(fs.existsSync(lock), false);
});

test('config set machine: another rename taking rename.lock between the check and this one\'s take wins; this one is refused', async () => {
    const w = await synced();
    const before = text(w.file);
    const lock = path.join(w.configDir, 'rename.lock');
    // the other run takes it while this one checks sync.lock
    const read = fs.readFileSync;
    const m = mock.method(fs, 'readFileSync', ((file: string, ...rest: unknown[]) => {
        if (file === path.join(w.configDir, 'sync.lock')) fs.writeFileSync(lock, NOW.toISOString());
        return (read as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);
    try {
        assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 1, out: '', err: en.renameBusy });
    } finally {
        m.mock.restore();
    }
    assert.equal(text(w.file), before);
    assert.equal(text(lock), NOW.toISOString(), 'the other run\'s lock');
});

test('a pending rename whose name another machine took: the sync says so; config set machine <other> drops it and renames from the old name', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })], data: await data20('mid', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] })) });
    await cli(w, ['sync', '--offline']);
    const { machineId } = loadConfig(w.file).config;
    saveConfig(w.file, { ...loadConfig(w.file).config, renaming: { from: 'test-host', to: 'mid' } });
    const theirs = Object.entries(snapshot(w.data)).filter(([f]) => f.replace(/\\/g, '/').startsWith('machines/mid'));
    assert.deepEqual(await cli(w, ['sync', '--offline']), { code: 1, out: '', err: fill(en.archiveError.exists, { machine: 'mid' }) });

    // the blocked name again: refused, and the marker that can never finish is gone
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'mid']), { code: 1, out: '', err: fill(en.archiveError.exists, { machine: 'mid' }) });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'test-host', machineId });

    saveConfig(w.file, { ...loadConfig(w.file).config, renaming: { from: 'test-host', to: 'mid' } });
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'desk', machineId });
    const files = Object.keys(snapshot(w.data)).map((f) => f.replace(/\\/g, '/'));
    assert.ok(files.includes(headerPath('desk')));
    assert.deepEqual(files.filter((f) => f.includes('test-host')), []);
    assert.deepEqual(Object.entries(snapshot(w.data)).filter(([f]) => f.replace(/\\/g, '/').startsWith('machines/mid')), theirs, 'the other machine untouched');
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
});

test('config set machine without data: a name another machine\'s header holds, in any letter case, is refused; a free one is saved', async () => {
    const w = world({ config: { machine: 'pc', machineId: 'id-pc' }, data: await data20('mid', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] })) });
    const before = text(w.file);
    for (const name of ['mid', 'MID'])
        assert.deepEqual(await cli(w, ['config', 'set', 'machine', name]), { code: 1, out: '', err: fill(en.archiveError.exists, { machine: name }) }, name);
    assert.equal(text(w.file), before);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'desk', machineId: 'id-pc' });
});

test('config set machine on a machine with no name yet, or the same name: a name another machine\'s header holds, in either form and any letter case, is refused', async () => {
    const data = await data20('alpha', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] }));
    const a = world({ claude: [claudeDir({})], data });
    saveConfig(a.file, { machine: 'Beta', machineId: 'id-a' });
    assert.equal((await cli(a, ['sync', '--offline'])).code, 0, 'a 3.0 header: machines/Beta.cc-cost');
    const exists = (machine: string) => ({ code: 1, out: '', err: fill(en.archiveError.exists, { machine }) });
    // B, with no config
    const b = world({ data });
    for (const name of ['alpha', 'ALPHA', 'beta', 'Beta']) {
        assert.deepEqual(await cli(b, ['config', 'set', 'machine', name]), exists(name), name);
        assert.equal(fs.existsSync(b.file), false, 'no config written');
    }
    // the same name another machine holds in another letter case
    saveConfig(b.file, { machine: 'BETA' });
    const before = text(b.file);
    assert.deepEqual(await cli(b, ['config', 'set', 'machine', 'BETA']), exists('BETA'));
    assert.equal(text(b.file), before);
    // its own header is its own: the same name again is saved
    assert.deepEqual(await cli(a, ['config', 'set', 'machine', 'Beta']), { code: 0, out: 'machine = Beta', err: '' });
    assert.deepEqual(await cli(b, ['config', 'set', 'machine', 'gamma']), { code: 0, out: 'machine = gamma', err: '' });
    assert.deepEqual(loadConfig(b.file).config, { machine: 'gamma' });
});

test('a pending rename to a name another machine holds, with nothing left under the old name: never adopted; redirected from the old name', async () => {
    const w = world({ claude: [claudeDir({})], data: await data20('mid', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] })) });
    const marked = { machine: 'test-host', machineId: 'id-th', renaming: { from: 'test-host', to: 'mid' } };
    saveConfig(w.file, marked);
    const theirs = snapshot(w.data);
    const exists = fill(en.archiveError.exists, { machine: 'mid' });
    assert.deepEqual(await cli(w, ['sync', '--offline']), { code: 1, out: '', err: exists });
    assert.deepEqual(loadConfig(w.file).config, marked, 'the sync leaves the config as it was');
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'mid']), { code: 1, out: '', err: exists });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'test-host', machineId: 'id-th' }, 'the old name, the marker dropped');
    saveConfig(w.file, marked);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'desk', machineId: 'id-th' });
    assert.deepEqual(snapshot(w.data), theirs, 'the other machine untouched');
});

test('config set machine: refused while a sync runs; a lock over 10 minutes old is from a run cut off', async () => {
    const w = await synced();
    const before = text(w.file);
    const lock = path.join(w.configDir, 'sync.lock');
    fs.writeFileSync(lock, new Date(NOW.getTime() - 9 * 60_000).toISOString());
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 1, out: '', err: en.syncRunning });
    assert.equal(text(w.file), before);
    assert.equal(fs.existsSync(path.join(w.configDir, 'rename.lock')), false);
    fs.writeFileSync(lock, new Date(NOW.getTime() - 11 * 60_000).toISOString());
    assert.equal((await cli(w, ['config', 'set', 'machine', 'desk'])).code, 0);
    assert.equal(loadConfig(w.file).config.machine, 'desk');
});

test('config set machine: a name another machine has, or another letter case of its own, is refused; the config as it was', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })], data: await data20('desk', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] })) });
    await cli(w, ['sync', '--offline']);
    const before = text(w.file);
    const files = snapshot(w.data);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 1, out: '', err: fill(en.archiveError.exists, { machine: 'desk' }) });
    assert.equal(text(w.file), before);
    assert.deepEqual(snapshot(w.data), files);
    assert.equal(fs.existsSync(path.join(w.configDir, 'rename.lock')), false);

    saveConfig(w.file, { ...loadConfig(w.file).config, machine: 'Mac' });
    await cli(w, ['sync', '--offline']);
    const mac = text(w.file);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'mac']), { code: 1, out: '', err: fill(en.archiveError.exists, { machine: 'mac' }) });
    assert.equal(text(w.file), mac);
});

test('config set machine: its data gone between the check and the rename (unknown): the marker removed, the config as it was', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const store = memoryStore();
    await syncThisMachine(contextOn(w, ['sync', '--offline'], store), { hostname });
    const before = text(w.file);
    // another copy of cc-cost removes it right after the check's read
    let reads = 0;
    const read = store.read;
    store.read = async (selection) => {
        if (++reads === 2) for (const f of [...store.files.keys()]) if (f.includes('test-host')) store.files.delete(f);
        return read(selection);
    };
    await assert.rejects(config(contextOn(w, ['config', 'set', 'machine', 'desk'], store)), (e) => e instanceof ArchiveError && e.kind === 'unknown');
    assert.equal(text(w.file), before);
    assert.equal(fs.existsSync(lockFile(createContext([], ioOf(w)), 'rename')), false);
});

test('config set machine: without data (none, or only a prices file), or the same name, only the config is saved', async () => {
    const w = world({ config: { machine: 'pc', machineId: 'id-pc' } });
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(loadConfig(w.file).config, { machine: 'desk', machineId: 'id-pc' });
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'desk']), { code: 0, out: 'machine = desk', err: '' });
    assert.deepEqual(fs.readdirSync(w.data), []);
    fs.mkdirSync(at(w.data, 'machines/desk'), { recursive: true });
    fs.writeFileSync(at(w.data, pricesPath('desk')), encode(pricesPath('desk'), { models: {} }));
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'pc']), { code: 0, out: 'machine = pc', err: '' });
    assert.ok(fs.existsSync(at(w.data, pricesPath('desk'))), 'left where it is');
});

test('config set machine with an unreachable server: ssh\'s message, exit 1, the config unchanged', async () => {
    const w = world({ config: { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk' }, data: '' });
    const before = text(w.file);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'pc'], { deps: { runner: down } }), { code: 1, out: '', err: unreachable });
    assert.equal(text(w.file), before);
    assert.equal(fs.existsSync(path.join(w.configDir, 'rename.lock')), false);
    // a pending rename that cannot be finished for another reason stops this one too
    saveConfig(w.file, { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk', renaming: { from: 'desk', to: 'mid' } });
    const pending = text(w.file);
    assert.deepEqual(await cli(w, ['config', 'set', 'machine', 'pc'], { deps: { runner: down } }), { code: 1, out: '', err: unreachable });
    assert.equal(text(w.file), pending);
});

// --- forget ---

// A terminal made of streams: keys written to `input` one by one, after the menu is drawn
function terminal() {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    let shown = '';
    const output = Object.assign(new Writable({ write(chunk, _enc, done) { shown += chunk; done(); } }), { columns: 80, isTTY: true });
    const press = async (...keys: string[]) => {
        for (const k of keys) {
            while (!shown.includes('\x1b[?25l')) await new Promise((r) => setImmediate(r));
            input.write(k);
            await new Promise((r) => setImmediate(r));
        }
    };
    return { io: { interactive: true, input, output } as Partial<Io>, press, shown: () => shown };
}

async function twoMachines() {
    const w = await synced();
    await data20('old-pc', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] }), w.data);
    return w;
}
const oldFiles = (w: World) => Object.keys(snapshot(w.data)).filter((f) => f.replace(/\\/g, '/').startsWith('machines/old-pc'));

test('forget --yes: the machine\'s files removed, and how many said', async () => {
    const w = await twoMachines();
    const n = oldFiles(w).length;
    assert.ok(n >= 2);
    assert.deepEqual(await cli(w, ['forget', 'old-pc', '--yes']), { code: 0, out: fill(en.forget.done, { machine: 'old-pc', n }), err: '' });
    assert.deepEqual(oldFiles(w), []);
    assert.ok(fs.existsSync(at(w.data, headerPath('test-host'))));
});

test('forget: this machine\'s own name, no name, an unknown name, no terminal without --yes: refused, nothing removed', async () => {
    const w = await twoMachines();
    const files = snapshot(w.data);
    const refuse = async (argv: string[], err: string, opts = {}) => assert.deepEqual(await cli(w, argv, opts), { code: 1, out: '', err }, argv.join(' '));
    await refuse(['forget', 'test-host', '--yes'], fill(en.forget.own, { machine: 'test-host' }));
    await refuse(['forget'], en.forget.usage);
    await refuse(['forget', 'nobody', '--yes'], fill(en.archiveError.nothing, { machine: 'nobody' }));
    await refuse(['forget', 'a/b', '--yes'], fill(en.configCheck.machine, { value: 'a/b' }));
    await refuse(['forget', 'old-pc'], en.forget.needsYes);
    // in a terminal, a name with no files is not asked about
    const t = terminal();
    await refuse(['forget', 'nobody'], fill(en.archiveError.nothing, { machine: 'nobody' }), { io: t.io });
    assert.equal(t.shown(), '');
    assert.deepEqual(snapshot(w.data), files);
});

test('forget in a terminal: asks, naming the machine and the number of files; No (the default) removes nothing', async () => {
    const w = await twoMachines();
    const n = oldFiles(w).length;
    const no = terminal();
    const declined = cli(w, ['forget', 'old-pc'], { io: no.io });
    await no.press('\r');
    assert.deepEqual(await declined, { code: 0, out: '', err: en.cancelled });
    assert.ok(no.shown().includes(fill(en.forget.confirm, { machine: 'old-pc', n })), no.shown());
    assert.equal(oldFiles(w).length, n);

    const yes = terminal();
    const accepted = cli(w, ['forget', 'old-pc'], { io: yes.io });
    await yes.press('1');
    assert.deepEqual(await accepted, { code: 0, out: fill(en.forget.done, { machine: 'old-pc', n }), err: '' });
    assert.deepEqual(oldFiles(w), []);
});

test('forget with an unreachable server: ssh\'s message and exit 1', async () => {
    const w = world({ config: { remote: 'pi@host:data', machine: 'desk' }, data: '' });
    assert.deepEqual(await cli(w, ['forget', 'pc', '--yes'], { deps: { runner: down } }), { code: 1, out: '', err: unreachable });
});

test('the help lists forget, in both languages', () => {
    assert.match(en.help, /\n {2}forget <machine> +\S/);
    assert.match(tr.help, /\n {2}forget <makine> +\S/);
});

test('a Task Scheduler that does not answer in time: status and doctor say unknown, setup --remove still deletes the task', async () => {
    const w = world();
    const calls: string[][] = [];
    // every probe times out; the delete works
    const exec = (cmd: string, args: string[]) => (calls.push([cmd, ...args]), args[0] === '/Delete'
        ? { status: 0, stdout: '', stderr: '' } : { status: null, stdout: '', stderr: 'ETIMEDOUT', timedOut: true as const });
    const opts = { io: { platform: 'win32' as const }, deps: { exec } };
    assert.equal(JSON.parse((await cli(w, ['status', '--json'], opts)).out).schedule, null);
    const lines = (await cli(w, ['status'], opts)).out.split('\n');
    assert.ok(lines.some((l) => l.startsWith(en.status.scheduler) && l.endsWith('? ' + en.status.unknown)), lines.join('\n'));
    assert.ok((await cli(w, ['status', '--lang', 'tr'], opts)).out.includes('? ' + tr.status.unknown));
    saveConfig(w.file, { setup: true });
    const found = JSON.parse((await cli(w, ['doctor', '--json'], opts)).out);
    assert.deepEqual(found.map((f: { check: string }) => f.check), ['scheduleUnknown'], 'unknown, not "no schedule"');
    assert.ok((await cli(w, ['doctor'], opts)).out.includes(en.doctor.scheduleUnknown));
    calls.length = 0;
    const r = await cli(w, ['setup', '--remove', '--no-color'], opts);
    assert.ok(r.out.includes(fill(en.setup.removed, { what: fill(en.setup.taskScheduler, { task: 'cc-cost-test' }) })), r.out);
    assert.ok(calls.some((c) => c.join(' ') === 'schtasks /Delete /TN cc-cost-test /F'));
});
