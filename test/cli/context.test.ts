import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigError, saveConfig, type Config } from '../../src/cli/config.ts';
import { createContext, parseFlags, resolveSettings, settingsJson, sshHint, storeFor, type Flags, type Io } from '../../src/cli/context.ts';
import { en } from '../../src/i18n/en.ts';
import { tr } from '../../src/i18n/tr.ts';
import { SshError, type Runner } from '../../src/store/ssh.ts';
import { tempDir } from '../tmp.ts';

// A home folder of its own per test, and an environment naming only it: nothing reads the real config or ~/.claude
function home() {
    const dir = tempDir('cc-cost-home-');
    return { dir, env: { HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: path.join(dir, 'xdg'), APPDATA: path.join(dir, 'AppData') } };
}
const claudeDir = (dir: string) => {
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    return dir;
};
const linux = (flags: Flags, config: Config, env: Record<string, string | undefined> = home().env) => resolveSettings(flags, config, env, 'linux');

test('parseFlags: 2.0\'s options without --location, and the positionals', () => {
    const { flags, args } = parseFlags(['config', 'set', 'lang', 'tr', '--machine', 'a', '--machine', 'b', '-y', '--no-color', '--since', '2026-01-01']);
    assert.deepEqual(args, ['config', 'set', 'lang', 'tr']);
    assert.deepEqual({ ...flags }, { machine: ['a', 'b'], yes: true, 'no-color': true, since: '2026-01-01' });
    assert.deepEqual({ ...parseFlags(['-h', '-v']).flags }, { help: true, version: true });
    assert.throws(() => parseFlags(['--location']), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
});

test('resolveSettings: the data folder from --sync-dir, then CC_COST_DIR, then the config, then <configDir>/data', () => {
    const h = home();
    const env = { ...h.env, CC_COST_DIR: '/env' };
    const config = { syncDir: '/config' };
    assert.equal(linux({ 'sync-dir': '/flag' }, config, env).dataDir, path.resolve('/flag'));
    assert.equal(linux({}, config, env).dataDir, path.resolve('/env'));
    assert.equal(linux({}, config, h.env).dataDir, path.resolve('/config'));
    assert.equal(linux({}, {}, h.env).dataDir, path.join(h.dir, 'xdg', 'cc-cost', 'data'));
    assert.equal(linux({}, {}, { ...h.env, CC_COST_DIR: '' }).dataDir, path.join(h.dir, 'xdg', 'cc-cost', 'data'), 'empty counts as unset');
    assert.equal(resolveSettings({}, {}, h.env, 'win32').dataDir, path.join(h.dir, 'AppData', 'cc-cost', 'data'));
});

test('resolveSettings: a server, unless --sync-dir or CC_COST_DIR names a folder for this run', () => {
    const h = home();
    const config = { remote: 'pi@host:cc-cost', syncDir: '/config' };
    assert.deepEqual([linux({}, config, h.env).remote, linux({}, config, h.env).dataDir], ['pi@host:cc-cost', undefined]);
    for (const [flags, env, dir] of [[{ 'sync-dir': '/flag' }, h.env, '/flag'], [{}, { ...h.env, CC_COST_DIR: '/env' }, '/env']] as const) {
        const s = linux(flags, config, env);
        assert.equal(s.remote, undefined);
        assert.equal(s.dataDir, path.resolve(dir));
    }
    assert.equal(linux({}, { remote: '' }, h.env).remote, undefined, 'an empty remote is none');
});

test('resolveSettings: language and time zone from the flag, then the config, then the default', () => {
    assert.equal(linux({ lang: 'tr' }, { lang: 'en' }).lang, 'tr');
    assert.equal(linux({}, { lang: 'tr' }).lang, 'tr');
    assert.equal(linux({}, {}).lang, 'en');
    assert.equal(linux({ tz: 'Asia/Tokyo' }, { timezone: 'Europe/Istanbul' }).timezone, 'Asia/Tokyo');
    assert.equal(linux({}, { timezone: 'Europe/Istanbul' }).timezone, 'Europe/Istanbul');
    assert.equal(linux({}, {}).timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('resolveSettings: the config\'s own keys as they are; no machine name before a sync chooses one', () => {
    const accounts = { a1: { name: 'work', plan: 'max5' } };
    const s = linux({}, { machine: 'mac', machineId: 'id1', anonymizeProjects: true, plan: 'pro', accounts, unassigned: 'a1' });
    assert.deepEqual([s.machine, s.machineId, s.anonymize, s.plan, s.accounts, s.unassigned], ['mac', 'id1', true, 'pro', accounts, 'a1']);
    const none = linux({}, {});
    assert.deepEqual([none.machine, none.machineId, none.anonymize, none.plan, none.accounts, none.unassigned], [undefined, undefined, false, undefined, undefined, undefined]);
});

test('resolveSettings: Claude folders from the config, then CLAUDE_CONFIG_DIR, then the home folder of the environment', () => {
    const h = home();
    const [a, b] = [claudeDir(tempDir()), claudeDir(tempDir())];
    const dot = claudeDir(path.join(h.dir, '.claude'));
    const env = { ...h.env, CLAUDE_CONFIG_DIR: b };
    assert.deepEqual(linux({}, { claudeDirs: [a] }, env).claudeDirs, [a]);
    assert.deepEqual(linux({}, {}, env).claudeDirs, [b]);
    assert.deepEqual(linux({}, {}, h.env).claudeDirs, [dot]);
    const xdg = claudeDir(path.join(h.dir, 'xdg', 'claude'));
    assert.deepEqual(linux({}, {}, h.env).claudeDirs, [dot, xdg]);
    assert.deepEqual(resolveSettings({}, {}, { USERPROFILE: h.dir }, 'win32').claudeDirs, [dot], 'USERPROFILE on Windows');
});

test('settingsJson: the data folder under 2.0\'s key syncDir', () => {
    const s = linux({ 'sync-dir': '/data' }, { machine: 'mac' }, { HOME: '/h' });
    const json = settingsJson(s);
    assert.equal(json.syncDir, path.resolve('/data'));
    assert.equal('dataDir' in json, false);
    assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(json))), ['syncDir', 'machine', 'lang', 'timezone', 'anonymize', 'claudeDirs']);
});

// A runner that records ssh's arguments and answers as told
function fakeRunner(status = 0, stderr = '') {
    const calls: string[][] = [];
    const run: Runner = async (args) => {
        calls.push(args);
        return { status, stdout: Buffer.alloc(0), stderr };
    };
    return { run, calls };
}

test('storeFor: a folder store, an SSH store through the runner, a folder when --sync-dir replaces the server', async () => {
    const h = home();
    const folder = storeFor(linux({}, {}, h.env));
    assert.equal(folder.where, path.join(h.dir, 'xdg', 'cc-cost', 'data'));
    assert.deepEqual(await folder.read('all'), new Map());

    const { run, calls } = fakeRunner();
    const ssh = storeFor(linux({}, { remote: 'pi@host:cc-cost' }, h.env), run);
    assert.equal(ssh.where, 'pi@host:cc-cost');
    assert.deepEqual(await ssh.read('all'), new Map());
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.includes('pi@host'));

    const over = storeFor(linux({ 'sync-dir': '/flag' }, { remote: 'pi@host:cc-cost' }, h.env), run);
    assert.equal(over.where, path.resolve('/flag'));
});

test('sshHint: what to check for each ssh failure, nothing when ssh said nothing known', () => {
    const hint = (stderr: string, remote = 'pi@host:cc-cost', status = 255) => sshHint(new SshError(status, stderr), remote, en);
    assert.match(hint('pi@host: Permission denied (publickey).')!, /did not let "pi" in/);
    assert.equal(hint('Permission denied (publickey).', 'host:cc-cost'), en.sshHint.auth, 'no user written');
    assert.equal(hint('ssh: connect to host host port 22: Connection refused'), en.sshHint.refused);
    assert.equal(hint('ssh: Could not resolve hostname host: nodename nor servname provided'), en.sshHint.resolve);
    assert.equal(hint('ssh: connect to host host port 22: Operation timed out'), en.sshHint.timeout);
    assert.match(hint('Host key verification failed.', 'ssh://pi@host:2222/cc-cost')!, /ssh-keygen -R "\[host\]:2222"/);
    assert.match(hint('Host key verification failed.')!, /ssh-keygen -R "host"/);
    assert.equal(hint('something else'), undefined, 'a failure ssh did not explain');
    assert.equal(hint('Permission denied', 'pi@host:cc-cost', 1), undefined, 'the remote command\'s own error');
    assert.equal(sshHint(new SshError(255, 'Connection refused'), 'pi@host:x', tr), tr.sshHint.refused, 'in the language given');
    assert.equal(hint('Connection refused', 'pi@host:2222:cc-cost'), undefined, 'an address that does not parse');
});

// An io that records what is printed, with no terminal
function fakeIo(env: Record<string, string | undefined>, over: Partial<Io> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = {
        out: (s) => out.push(s), err: (s) => err.push(s), env, platform: 'linux', now: () => new Date('2026-12-19T12:00:00Z'),
        interactive: false, color: true, input: {} as Io['input'], output: {} as Io['output'], ...over,
    };
    return { io, out, err };
}

test('createContext: flags, config, settings, texts, package and paths from argv and io alone', () => {
    const h = home();
    const configFile = path.join(h.dir, 'xdg', 'cc-cost', 'config.json');
    saveConfig(configFile, { lang: 'tr', machine: 'mac', machineId: 'id1' });
    const { io } = fakeIo(h.env);
    const ctx = createContext(['daily', '--since', '2026-12-01'], io);
    assert.deepEqual(ctx.args, ['daily']);
    assert.deepEqual({ ...ctx.flags }, { since: '2026-12-01' });
    assert.deepEqual(ctx.config, { lang: 'tr', machine: 'mac', machineId: 'id1' });
    assert.equal(ctx.configExisted, true);
    assert.equal(ctx.settings.machine, 'mac');
    assert.equal(ctx.t, tr);
    assert.equal(ctx.io, io);
    assert.deepEqual(ctx.paths, { configDir: path.dirname(configFile), configFile });
    const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
    assert.deepEqual(ctx.pkg, { name: pkg.name, version: pkg.version, repo: 'https://github.com/ugurcandede/cc-cost' });
    assert.equal(ctx.store.where, path.join(h.dir, 'xdg', 'cc-cost', 'data'));
    assert.equal(ctx.store, ctx.store, 'made once');
    assert.equal(ctx.paint('bold', 'x'), '\x1b[1mx\x1b[22m');
});

test('createContext: no config file; --lang and --no-color; the platform from io', () => {
    const h = home();
    const ctx = createContext(['--lang', 'xx', '--no-color'], fakeIo(h.env, { platform: 'win32' }).io);
    assert.equal(ctx.configExisted, false);
    assert.deepEqual(ctx.config, {});
    assert.equal(ctx.t, en, 'English for a language without texts');
    assert.equal(ctx.paths.configFile, path.join(h.dir, 'AppData', 'cc-cost', 'config.json'));
    assert.equal(ctx.paint('bold', 'x'), 'x');
    assert.equal(createContext([], fakeIo(h.env, { color: false }).io).paint('bold', 'x'), 'x');
});

test('createContext: a broken config.json is its error', () => {
    const h = home();
    const file = path.join(h.dir, 'xdg', 'cc-cost', 'config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"machine": ');
    assert.throws(() => createContext([], fakeIo(h.env).io), (e) => e instanceof ConfigError && e.file === file);
});

test('createContext: the server through the runner given; a remote that does not parse fails only when the store is used', async () => {
    const h = home();
    const file = path.join(h.dir, 'xdg', 'cc-cost', 'config.json');
    saveConfig(file, { remote: 'pi@host:cc-cost' });
    const { run, calls } = fakeRunner(255, 'ssh: connect to host host port 22: Connection refused');
    const ctx = createContext(['status'], fakeIo(h.env).io, { runner: run });
    await assert.rejects(ctx.store.read('all'), (e) => e instanceof SshError && e.kind === 'refused');
    assert.equal(calls.length, 1);

    saveConfig(file, { remote: 'pi@host:2222:cc-cost' });
    const bad = createContext(['config', 'set', 'remote', 'pi@host:cc-cost'], fakeIo(h.env).io);
    assert.equal(bad.settings.remote, 'pi@host:2222:cc-cost');
    assert.throws(() => bad.store, /not user@host:path/);
});
