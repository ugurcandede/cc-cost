import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { configDir } from '../../src/cli/config.ts';
import { shortDate } from '../../src/cli/format.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { hookRunner, installHook } from '../../src/setup/hook.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { sync as sync20 } from '../v2/sync.ts';

// The 3.0 command line end to end: node src/cli/bin.ts spawned as a shell, a schedule or a hook runs it, without a
// terminal and --offline, each run on a home, config folder, Claude folder and data folder of the test's own (named
// explicitly; test/isolate.mjs keeps any key left out away from the real ones). These runs count toward coverage.

const ROOT = path.join(import.meta.dirname, '..', '..');
const BIN = path.join(ROOT, 'src', 'cli', 'bin.ts');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };

type Env = Record<string, string | undefined>;

// A home of its own: config folder, Claude folder (the given one, else none) and data folder inside it
function home(over: Env = {}) {
    const dir = tempDir('cc-cost-e2e-home-');
    const env: Env = {
        ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'AppData'), XDG_CONFIG_HOME: path.join(dir, '.config'),
        CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CC_COST_DIR: path.join(dir, 'data'), CC_COST_TASK: 'cc-cost-test', NO_COLOR: '1',
        CI: '1', // no statistics, the same here as in CI; DO_NOT_TRACK (test/isolate.mjs) would save it into the config
        ...over,
    };
    const config = configDir(env, process.platform);
    return { dir, env, config, configFile: path.join(config, 'config.json') };
}
type Home = ReturnType<typeof home>;

function spawned(script: string, h: Home, args: string[]) {
    const r = spawnSync(process.execPath, [script, ...args, '--offline'], { env: h.env, input: '', encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
}
const cc = (h: Home, ...args: string[]) => spawned(BIN, h, args);
const ok = (r: ReturnType<typeof cc>) => {
    assert.equal(r.code, 0, r.err);
    return r;
};
const json = (r: ReturnType<typeof cc>) => JSON.parse(ok(r).out);
const writeConfig = (h: Home, config: object) => {
    fs.mkdirSync(h.config, { recursive: true });
    fs.writeFileSync(h.configFile, JSON.stringify(config));
};
const readConfig = (h: Home) => JSON.parse(fs.readFileSync(h.configFile, 'utf8'));

// Opus and Sonnet 5 only, every call under 100,000 tokens: none priced by tier, where 2.0 and 3.0 differ on purpose
const sonnet = (id: string, over: Record<string, unknown>) => {
    const c = call(id, over);
    return { ...c, message: { ...c.message, model: 'claude-sonnet-5' } };
};
// Two projects: Q:\Projects\app (claudeDir's) and Q:\Projects\web
function transcripts() {
    const dir = claudeDir({
        'a.jsonl': [
            call('1'),
            call('2', { timestamp: '2026-09-11T09:00:00.000Z' }, { output_tokens: 40 }), // a streaming partial of 2
            call('2', { timestamp: '2026-09-11T09:00:00.000Z' }, { output_tokens: 400 }),
            sonnet('3', { timestamp: '2026-09-11T23:30:00.000Z', sessionId: 'sess-2' }),
        ],
        'b.jsonl': [call('4', { timestamp: '2026-10-02T08:00:00.000Z', sessionId: 'sess-3' }, { input_tokens: 5000 })],
    });
    const web = path.join(dir, 'projects', 'Q--Projects-web');
    fs.mkdirSync(web);
    fs.writeFileSync(path.join(web, 'c.jsonl'), JSON.stringify(sonnet('5', { sessionId: 'sess-4', cwd: 'Q:\\Projects\\web' })) + '\n');
    return dir;
}
const CALLS = 5;

// Every file under a folder, as relative paths
const files = (dir: string) =>
    fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort() : [];

test('e2e: --help and --version', () => {
    assert.deepEqual(cc(home(), '--version'), { code: 0, out: pkg.version + '\n', err: '' });
    const help = ok(cc(home(), '--help'));
    assert.match(help.out, /Usage: cc-cost/);
    assert.match(help.out, /forget <machine>/);
});

test('e2e: no data at all (an empty data folder, no Claude folder): the bare command says so and exits 0', () => {
    const h = home();
    fs.mkdirSync(h.env.CC_COST_DIR!);
    const r = cc(h);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, new RegExp(en.noData));
    assert.equal(r.err.trim(), en.noClaudeDirs);
});

test('e2e: a sync, then every report from the stored data; --json, --csv and a filter', () => {
    const h = home({ CLAUDE_CONFIG_DIR: transcripts() });
    writeConfig(h, { timezone: 'UTC', machine: 'desk' });
    assert.deepEqual(cc(h, 'sync'), { code: 0, out: '', err: '' });
    // Each report's own rows for the fixture, at the bundled prices: 5 calls, $0.05, 2 models, 2 projects, 4 sessions
    const total = /^Total +5\.0K +800 +250 +5\.0K +5 +\$0\.05$/m;
    const expected: Record<string, RegExp[]> = {
        '': [/^TOTAL \$0\.05 · 5 API calls · 1 machines$/m, /^app +\$0\.04 +96\.9%$/m],
        daily: [/^2026-09-10 +20 +200 +100 +2\.0K +2 +\$0\.00$/m, /^2026-10-02 +5\.0K +100 +50 +1\.0K +1 +\$0\.03$/m, total],
        weekly: [/^2026-09-07 +40 +700 +200 +4\.0K +4 +\$0\.02$/m, total],
        monthly: [/^2026-09 +40 +700 +200 +4\.0K +4 +\$0\.02$/m, /^2026-10 +5\.0K +100 +50 +1\.0K +1 +\$0\.03$/m, total],
        models: [/^claude-opus-5 +3 .* \$0\.04 +93\.8%$/m, /^claude-sonnet-5 +2 .* \$0\.00 +6\.2%$/m],
        machines: [/^desk +5 .* \$0\.05 +100\.0%$/m],
        accounts: [/^Total +5 .* \$0\.05 +100\.0%$/m],
        projects: [/^app +4 .* \$0\.04 +96\.9%$/m, /^web +1 .* \$0\.00 +3\.1%$/m],
        sessions: [/^sess-3 +app +desk +2026-10-02 +2026-10-02 +1 .* \$0\.03$/m, /^sess-4 +web +desk /m],
        agents: [/^main thread +5 .* \$0\.05 +100\.0%$/m],
        skills: [/^\(none\) +5 .* \$0\.05 +100\.0%$/m],
        mcp: [/^\(none\) +5 .* \$0\.05 +100\.0%$/m],
        insights: [/^ {2}Cost +\$0\.05$/m, /^ {2}API calls +5 /m],
        plan: [/^2026-10 +2 +\$0\.03 /m, /^Total +23 +\$0\.05 /m],
        blocks: [/^2026-10-02 08:00 +2026-10-02 13:00 +1 +6\.2K +\$0\.03 /m, /^Total +5 +11\.1K +\$0\.05 /m],
    };
    for (const [cmd, lines] of Object.entries(expected)) {
        const r = cc(h, ...(cmd ? [cmd] : []), '--no-sync');
        assert.equal(r.code, 0, `${cmd}: ${r.err}`);
        for (const line of lines) assert.match(r.out, line, cmd);
    }
    const models = json(cc(h, 'models', '--json', '--no-sync'));
    assert.deepEqual(models.models.map((m: { model: string }) => m.model).sort(), ['claude-opus-5', 'claude-sonnet-5']);
    assert.equal(models.totals.calls, CALLS);
    assert.deepEqual(json(cc(h, 'machines', '--json', '--no-sync')).machines.map((m: { machine: string }) => m.machine), ['desk']);
    assert.match(ok(cc(h, 'daily', '--csv', '--no-sync')).out, /^Date,/);
    assert.match(ok(cc(h, 'daily', '--no-sync', '--since', '2026-12-01')).out, new RegExp(en.noData));
    assert.equal(cc(h, 'daily', '--since', 'yesterday').code, 1);
    assert.equal(cc(h, 'insights', '--csv').code, 1);
    assert.equal(cc(h, 'nope').code, 1);
});

test('e2e: a 2.0 installation (Review Focus #1): the first 3.0 run keeps the name, writes the id, converts the archive and prints 2.0\'s totals', async () => {
    // A config and a data folder 2.0 wrote (its sync, kept in test/v2), and the Claude folder
    const b = home({ CLAUDE_CONFIG_DIR: transcripts() });
    writeConfig(b, { machine: 'mac', timezone: 'UTC', lang: 'en' });
    await sync20({ syncDir: b.env.CC_COST_DIR!, machine: 'mac', lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [b.env.CLAUDE_CONFIG_DIR!] });
    assert.ok(fs.existsSync(path.join(b.env.CC_COST_DIR!, 'machines', 'mac.json')), '2.0\'s header');

    // what 2.0's daily, models and projects --json printed for this folder, pinned before 2.0's code went
    const v2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'v2-reports.json'), 'utf8'));
    const old = v2.daily;
    const now = json(cc(b, 'daily', '--json'));
    assert.equal(now.totals.calls, CALLS);
    assert.deepEqual(now, old);
    for (const report of ['models', 'projects']) {
        const same = json(cc(b, report, '--json', '--no-sync'));
        assert.deepEqual(same, v2[report], report);
        assert.equal(same[report].length, 2, report);
    }

    const config = readConfig(b);
    assert.equal(config.machine, 'mac');
    assert.match(config.machineId, /\S/);
    assert.equal(config.setup, true);
    const data = files(b.env.CC_COST_DIR!);
    assert.ok(data.includes(path.join('machines', 'mac.cc-cost')), data.join(', '));
    assert.ok(!data.includes(path.join('machines', 'mac.json')), '2.0\'s files moved out');
    assert.ok(data.some((p) => p.startsWith('backup' + path.sep) && p.endsWith(path.join('machines', 'mac.json'))), 'and kept in backup/');
    // the next run is a 3.0 one like any other
    assert.deepEqual(json(cc(b, 'daily', '--json')), old);
});

test('e2e: setup --yes --no-schedule --no-hook, then status', () => {
    const claude = transcripts();
    const h = home({ CLAUDE_CONFIG_DIR: claude });
    const s = ok(cc(h, 'setup', '--yes', '--no-schedule', '--no-hook'));
    assert.match(s.out, new RegExp(en.setup.firstSync));
    const config = readConfig(h);
    assert.equal(config.setup, true);
    const status = json(cc(h, 'status', '--json'));
    assert.equal(status.schedule, false);
    assert.equal(status.hook, false);
    assert.deepEqual(status.claudeDirs, [claude]);
    assert.equal(status.machine, config.machine);
    assert.equal(status.machineId, config.machineId);
    assert.deepEqual(status.machines.map((m: { name: string }) => m.name), [config.machine]);
    assert.match(ok(cc(h, 'status')).out, new RegExp(config.machineId));
});

test('e2e: config set checks each value; a bad one changes nothing', () => {
    const h = home();
    for (const [key, value] of [['lang', 'xx'], ['plan', 'gold'], ['timezone', 'Mars/Base'], ['remote', 'pi@host:2222:cc-cost'], ['nope', 'x'], ['machine', 'work/pc'], ['machine', 'index']])
        assert.equal(cc(h, 'config', 'set', key!, value!).code, 1, `${key} ${value}`);
    assert.ok(!fs.existsSync(h.configFile));
    assert.equal(ok(cc(h, 'config', 'set', 'machine', 'Work PC')).out, 'machine = Work PC\n');
    ok(cc(h, 'config', 'set', 'lang', 'tr'));
    ok(cc(h, 'config', 'set', 'plan', 'pro'));
    const shown = JSON.parse(ok(cc(h, 'config', '--json')).out.split('\n').slice(1).join('\n'));
    assert.deepEqual([shown.machine, shown.lang, shown.plan], ['Work PC', 'tr', 'pro']);
});

test('e2e: doctor finds a ghost (one machine under two names); forget --yes removes it; then a rename', () => {
    const claude = transcripts();
    const data = tempDir('cc-cost-e2e-data-');
    // the ghost (an old name) syncs first, mac last: doctor says to keep mac
    // a systemctl that fails, ahead of any real one, then node: on Linux doctor says no schedule can be added here
    const bin = tempDir('cc-cost-e2e-bin-');
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const PATH = [bin, path.dirname(process.execPath)].join(path.delimiter);
    const [ghost, mac] = ['10.0.0.12', 'mac'].map((machine) => {
        const h = home({ CLAUDE_CONFIG_DIR: claude, CC_COST_DIR: data, PATH });
        writeConfig(h, { machine, timezone: 'UTC' });
        ok(cc(h, 'sync'));
        return h;
    });
    // a config was there before the first sync (setup is taken as done), and there is no schedule: a note first
    const [note, ...found] = json(cc(ghost!, 'doctor', '--json'));
    assert.equal(note.check, 'noSchedule');
    const updated: string[] = found[0].updated;
    assert.ok(updated[0]! < updated[1]!, updated.join(' < '));
    const title = `10.0.0.12 — last update ${shortDate(updated[0]!, new Date(), en, 'UTC')},`;
    assert.deepEqual(found, [{
        check: 'sharedSessions', machines: ['10.0.0.12', 'mac'], updated, sessions: 4, keep: 'mac',
        group: 'machines', level: 'warning', title, action: 'cc-cost forget 10.0.0.12',
    }]);
    const G = en.doctor.groups;
    assert.equal(ok(cc(mac!, 'doctor')).out, [
        'cc-cost doctor · 2 notes', '', G[process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'other'], `  i ${en.doctor.noScheduleNoHook}`,
        `      → ${['darwin', 'win32'].includes(process.platform) ? en.doctor.noScheduleDo : fill(en.doctor.noSchedulerNoHookDo, { reason: en.setup.noSystemctl })}`,
        '', 'Machines', `  ! ${title}`, '      and holds 4 sessions mac also has (counted twice)', '      → cc-cost forget 10.0.0.12',
    ].join('\n') + '\n');

    assert.equal(cc(mac!, 'forget', '10.0.0.12').code, 1, 'no terminal: --yes needed');
    assert.match(ok(cc(mac!, 'forget', '10.0.0.12', '--yes')).out, /Removed "10\.0\.0\.12"/);
    assert.deepEqual(json(cc(mac!, 'doctor', '--json')).map((f: { check: string }) => f.check), ['noSchedule']);
    assert.equal(cc(mac!, 'forget', 'mac', '--yes').code, 1, 'never this machine');

    const id = readConfig(mac!).machineId;
    assert.equal(ok(cc(mac!, 'config', 'set', 'machine', 'studio')).out, 'machine = studio\n');
    assert.deepEqual(readConfig(mac!).machine, 'studio');
    assert.equal(readConfig(mac!).machineId, id, 'the id stays');
    const machines = json(cc(mac!, 'machines', '--json'));
    assert.deepEqual(machines.machines.map((m: { machine: string }) => m.machine), ['studio']);
    assert.equal(machines.totals.calls, CALLS, 'counted once');
    assert.deepEqual(files(data).filter((p) => /^machines[\\/](mac|10\.0\.0\.12)[.\\/]/.test(p)), [], 'nothing left under the old names');
    assert.deepEqual(files(mac!.config), ['config.json'], 'no lock or marker left');
});

// Review Focus #4: stdin a pipe left open, as a hook or a scheduler leaves it: every run ends by itself
test('e2e: without a terminal nothing waits for input; --quiet prints nothing on success', async () => {
    const h = home({ CLAUDE_CONFIG_DIR: transcripts() });
    const open = (...args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [BIN, ...args, '--offline'], { env: h.env, stdio: 'pipe' });
        let out = '';
        let err = '';
        child.stdout.setEncoding('utf8').on('data', (s: string) => { out += s; });
        child.stderr.setEncoding('utf8').on('data', (s: string) => { err += s; });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`waited for input: cc-cost ${args.join(' ')}`));
        }, 30_000);
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code, out, err });
        });
    });
    assert.deepEqual(await open('sync', '--quiet'), { code: 0, out: '', err: '' });
    assert.equal((await open()).code, 0);
    assert.equal((await open('config')).code, 0);
    assert.deepEqual(await open('forget', 'other'), { code: 1, out: '', err: en.forget.needsYes + '\n' });
    assert.equal((await open('setup', '--no-schedule', '--no-hook')).code, 0);
    assert.equal(readConfig(h).setup, true, 'setup took its defaults');
});

// This checkout as npm installs it (<prefix>/lib/node_modules/@ugurcandede/cc-cost), so healing takes it for an installed
// package, which a checkout never is: the sources stripped of their types into .js, as Node strips none under node_modules
function installedCopy() {
    const pkgDir = path.join(tempDir('cc-cost-e2e-npm-'), 'lib', 'node_modules', '@ugurcandede', 'cc-cost');
    const src = path.join(ROOT, 'src');
    for (const f of fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
        const out = path.join(pkgDir, 'dist', f.replace(/\.ts$/, '.js'));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const js = stripTypeScriptTypes(fs.readFileSync(path.join(src, f), 'utf8'));
        fs.writeFileSync(out, js.replace(/(['"])(\.{1,2}\/[^'"\n]*)\.ts\1/g, '$1$2.js$1'));
    }
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(pkgDir, 'package.json'));
    return path.join(pkgDir, 'dist', 'cli', 'bin.js');
}

// Review Focus #4: a hook whose script is gone is healed only in a terminal, never from a hook, schedule or pipe
test('e2e: an installed copy without a terminal never heals a broken hook; in a terminal it does', () => {
    const claude = transcripts();
    const settings = path.join(claude, 'settings.json');
    const h = home({ CLAUDE_CONFIG_DIR: claude });
    writeConfig(h, { setup: true, timezone: 'UTC' });
    installHook({ node: process.execPath, script: path.join(h.dir, 'gone', 'dist', 'cli', 'bin.js') }, settings);
    const text = fs.readFileSync(settings, 'utf8');
    const bin = installedCopy();
    const run = (...pre: string[]) => spawnSync(process.execPath, [...pre, bin, '--offline'], { env: h.env, input: '', encoding: 'utf8', timeout: 60_000 });

    const piped = run();
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(piped.stdout, /^TOTAL \$0\.05 · 5 API calls/m);
    assert.equal(fs.readFileSync(settings, 'utf8'), text, 'the hook left as it was');

    // the control: stdin and stdout posing as a terminal (test/fake-tty.mjs), the same copy heals it
    const tty = run('--import', pathToFileURL(path.join(ROOT, 'test', 'fake-tty.mjs')).href);
    assert.equal(tty.status, 0, tty.stderr);
    assert.equal(hookRunner(settings)!.script, fs.realpathSync(bin).replace(/\\/g, '/'));
});

// Review Focus #2: a server through a fake ssh first on PATH (test/cli/fake-ssh.sh). POSIX only: the fake is a sh script.
const posix = { skip: process.platform === 'win32' && 'the fake ssh is a POSIX sh script' };

function sshWorld(remote: string) {
    const bin = tempDir('cc-cost-e2e-bin-');
    fs.copyFileSync(path.join(import.meta.dirname, 'fake-ssh.sh'), path.join(bin, 'ssh'));
    fs.chmodSync(path.join(bin, 'ssh'), 0o755);
    const server = tempDir('cc-cost-e2e-server-');
    const tmp = tempDir('cc-cost-e2e-tmp-'); // the run's os.tmpdir()
    // CC_COST_DIR empty: a data folder would take the server's place
    const h = home({ CLAUDE_CONFIG_DIR: transcripts(), CC_COST_DIR: '', PATH: bin + path.delimiter + process.env.PATH, FAKE_SSH_SERVER: server, TMPDIR: tmp });
    ok(cc(h, 'config', 'set', 'remote', remote));
    ok(cc(h, 'config', 'set', 'timezone', 'UTC'));
    return { h, bin, server, tmp };
}

// The .cc-cost files under the repository, but its dependencies and git
function repoArchives() {
    const found: string[] = [];
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory() && !['node_modules', '.git'].includes(e.name)) walk(path.join(dir, e.name));
            else if (e.isFile() && e.name.endsWith('.cc-cost')) found.push(path.join(dir, e.name));
        }
    };
    walk(ROOT);
    return found.sort();
}

test('e2e: SSH mode (Review Focus #2): a sync and a report on the server; nothing of the archive on this computer', posix, () => {
    const before = repoArchives();
    const { h, bin, server, tmp } = sshWorld('pi@fake:data');
    // the fake refuses a command reaching outside its folder, so the runs below stayed inside it
    const fake = (command: string) => spawnSync(path.join(bin, 'ssh'), ['pi@fake', `sh -c '${command}'`], { env: h.env }).status;
    for (const command of ['ls /', 'ls ../', 'ls ~', 'ls $HOME', 'ls ${HOME}', 'ls 2>/dev/nullfoo']) assert.equal(fake(command), 255, command);
    assert.equal(fake('ls 2>/dev/null'), 0);

    ok(cc(h, 'config', 'set', 'machine', 'laptop'));
    assert.deepEqual(cc(h, 'sync'), { code: 0, out: '', err: '' });
    const onServer = files(path.join(server, 'data'));
    assert.ok(onServer.includes(path.join('machines', 'laptop.cc-cost')), onServer.join(', '));
    const daily = json(cc(h, 'daily', '--json'));
    assert.equal(daily.totals.calls, CALLS);
    assert.deepEqual(json(cc(h, 'machines', '--json', '--no-sync')).machines.map((m: { machine: string }) => m.machine), ['laptop']);
    const status = json(cc(h, 'status', '--json'));
    assert.deepEqual([status.remote, status.syncDir, status.machines.length], ['pi@fake:data', '', 1]);
    ok(cc(h, 'doctor'));

    // no mirror, no temp copy, no lock left: the config folder holds the config, the run's temp folder nothing
    assert.deepEqual(files(h.config), ['config.json']);
    assert.deepEqual(files(h.dir).filter((f) => f.endsWith('.cc-cost')), []);
    assert.deepEqual(files(tmp), []);
    assert.deepEqual(repoArchives(), before);
});

test('e2e: SSH mode, the server down: ssh\'s message with the hint and exit 1; status and config go on', posix, () => {
    const { h } = sshWorld('pi@down:data');
    const reason = 'ssh: connect to host down port 22: Connection refused';
    assert.deepEqual(cc(h, 'daily'), { code: 1, out: '', err: fill(en.remoteFailed, { remote: 'pi@down:data', reason }) + '\n  ' + en.sshHint.refused + '\n' });
    assert.equal(cc(h, 'sync').code, 1);
    const status = cc(h, 'status', '--json');
    assert.equal(status.code, 0);
    assert.match(status.err, /Connection refused/);
    assert.equal(JSON.parse(status.out).remote, 'pi@down:data');
    assert.equal(cc(h, 'config', '--json').code, 0);
    assert.deepEqual(files(h.config), ['config.json']);
});
