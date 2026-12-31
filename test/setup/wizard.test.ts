import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { headerPath, monthPath } from '../../src/archive/files.ts';
import { configFile, loadConfig, saveConfig, type Config } from '../../src/cli/config.ts';
import { createContext, type Io } from '../../src/cli/context.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { tr } from '../../src/i18n/tr.ts';
import { accountId, folderAccountId } from '../../src/scan/accounts.ts';
import { hookInstalled, installHook } from '../../src/setup/hook.ts';
import { settingsMenu, wizard } from '../../src/setup/wizard.ts';
import type { RunResult } from '../../src/store/ssh.ts';
import { sync as sync20 } from '../v2/sync.ts';
import { call, claudeDir, PROJECT } from '../scan/transcripts.ts';
import { fakeSystem } from './fake-system.ts';
import { tempDir } from '../tmp.ts';
import { cli, data20, NOW, snapshot, world, type CliOptions, type World } from '../cli/harness.ts';

// The questions of `setup` and `config`, answered key by key in a terminal made of streams, as a person would type:
// each key goes in once a question waits for it.

const KEY = { down: '\x1b[B', enter: '\r', space: ' ' };
const tick = () => new Promise((r) => setImmediate(r));
const refused = 'ssh: connect to host host port 22: Connection refused';
const down = async (): Promise<RunResult> => ({ status: 255, stdout: Buffer.alloc(0), stderr: refused });
const unreachable = fill(en.remoteFailed, { remote: 'pi@host:data', reason: refused }) + '\n  ' + en.sshHint.refused;
const self = { node: '/usr/bin/node', script: '/opt/cc-cost/src/cli/bin.ts' };

function terminal() {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    let written = '';
    const output = Object.assign(new Writable({ write(chunk, _enc, done) { written += chunk; done(); } }), { columns: 120, isTTY: true });
    return { input, output, shown: () => stripVTControlCharacters(written) };
}

// cc-cost run in a terminal, its lines drawn there too; fails if a key is left with no question for it, or a
// question is left waiting
async function drive(w: World, argv: string[], keys: string[], opts: CliOptions = {}) {
    const t = terminal();
    let done = false;
    const run = cli(w, argv, {
        deps: opts.deps,
        io: { interactive: true, input: t.input, output: t.output, out: (s) => t.output.write(s + '\n'), ...opts.io },
    }).finally(() => (done = true));
    run.catch(() => {}); // awaited at the end; not left unhandled while the keys go in
    const asked = async () => {
        while (!t.input.listenerCount('keypress')) {
            if (done) return false;
            await tick();
        }
        return true;
    };
    for (const k of keys) {
        if (!(await asked())) assert.fail(`no question for ${JSON.stringify(k)}:\n${t.shown()}`);
        t.input.write(k);
        await tick();
    }
    if (await asked()) assert.fail(`a question is left waiting:\n${t.shown()}`);
    return { ...(await run), shown: t.shown() };
}

const login = (uuid: string, organizationType: string) => JSON.stringify({ oauthAccount: { accountUuid: uuid, organizationUuid: 'o', organizationType } });
const idOf = (uuid: string) => accountId(uuid, 'o');

// A world whose home holds Claude Code folders, each with one call and, given an organization type, a login
function home(folders: Record<string, string | null> = { '.claude': 'claude_max' }, config?: Config, data?: string) {
    const w = world({ config, data });
    for (const [name, org] of Object.entries(folders)) {
        const dir = path.join(w.home, name);
        fs.mkdirSync(path.join(dir, PROJECT), { recursive: true });
        fs.writeFileSync(path.join(dir, PROJECT, 'a.jsonl'), JSON.stringify(call(name)) + '\n');
        if (org) fs.writeFileSync(path.join(dir, '.claude.json'), login('u' + name, org));
    }
    return w;
}
const dir = (w: World, name: string) => path.join(w.home, name);
const saved = (w: World) => loadConfig(w.file).config;
const linux = () => fakeSystem('linux').sys.exec;
const timer = (w: World) => path.join(w.env.XDG_CONFIG_HOME!, 'systemd', 'user', 'cc-cost-test.timer');
const settingsOf = (w: World, name = '.claude') => path.join(dir(w, name), 'settings.json');
const tilde = (...p: string[]) => path.join('~', ...p).replace(/[\\/.]/g, (c) => '\\' + c);

// ---------- setup

test('setup in a terminal: English, this machine only, the account named, its plan from the login, schedule and hook on', async () => {
    const w = home();
    const r = await drive(w, ['setup', '--offline'], ['\r', '\r', 'Work\r', '\r', '\r', '\r'], { deps: { exec: linux() } });
    assert.equal(r.code, 0, r.shown + r.err);
    assert.match(r.shown, /^cc-cost \S+ setup$/m);
    assert.match(r.shown, /\[1\/5\] Language {2}✓ English/);
    assert.match(r.shown, /\[2\/5\] Where to keep the data {2}✓ This machine only/);
    assert.match(r.shown, new RegExp(`\\[3/5\\] Claude account in ${tilde('.claude')} {2}✓ Work`));
    assert.match(r.shown, /Plan found in its login: Max 5x\. /);
    assert.match(r.shown, /Work: plan {2}✓ Max 5x/);
    assert.match(r.shown, /\[4\/5\] Sync every day at 10:23 {2}✓ Yes/);
    assert.match(r.shown, /\[5\/5\] Sync when a Claude Code session ends {2}✓ Yes/);
    const config = saved(w);
    assert.equal(config.setup, true);
    assert.equal(config.lang, 'en');
    assert.equal(config.syncDir, undefined);
    assert.deepEqual(config.accounts, { [idOf('u.claude')]: { name: 'Work', plan: 'max5x' } });
    assert.ok(r.shown.includes('✓ ' + fill(en.setup.saved, { file: w.file })));
    assert.ok(fs.existsSync(timer(w)), 'the schedule');
    assert.ok(hookInstalled(settingsOf(w)), 'the hook');
    // the first sync and the summary
    assert.ok(r.shown.includes('\n' + en.setup.firstSync + '\n'));
    assert.ok(r.shown.includes(fill(en.scanned, { machine: 'test-host', files: 1, dupes: 0 })));
    assert.ok(fs.existsSync(path.join(w.data, ...headerPath('test-host').split('/'))));
    assert.equal(config.machine, 'test-host');
    assert.equal(r.err, '');
});

test('setup: Türkçe picked first, every question after it is in Turkish; q cancels and saves nothing, also half-way', async () => {
    const w = home();
    const r = await drive(w, ['setup'], ['2', 'q']);
    assert.equal(r.code, 0);
    assert.match(r.shown, /\[1\/5\] Language {2}✓ Türkçe/);
    assert.ok(r.shown.includes(tr.setup.stepWhere));
    // the cancel line goes to stderr
    assert.equal(r.err, '\n' + tr.setup.cancelled);
    assert.ok(!r.shown.includes(tr.setup.cancelled), r.shown);
    assert.equal(fs.existsSync(w.file), false);

    saveConfig(w.file, { lang: 'en', machine: 'desk' });
    const before = fs.readFileSync(w.file, 'utf8');
    const half = await drive(w, ['setup', '--no-schedule', '--no-hook'], ['\r', '\r', 'Work\r', 'q']);
    assert.equal(half.err, '\n' + en.setup.cancelled);
    assert.equal(fs.readFileSync(w.file, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(w.data), [], 'nothing synced');

    // and nothing under --quiet
    const quiet = await drive(w, ['setup', '--quiet'], ['q']);
    assert.deepEqual([quiet.code, quiet.err], [0, '']);
    assert.ok(!quiet.shown.includes(en.setup.cancelled), quiet.shown);
});

test('setup: the synced folders found come first (Syncthing marked beta); --no-schedule --no-hook ask neither', async () => {
    const w = home();
    fs.mkdirSync(dir(w, 'Dropbox'));
    fs.mkdirSync(dir(w, 'Sync'));
    const state = path.join(w.home, '.local', 'state', 'syncthing');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'config.xml'), '<configuration><folder id="a" path="~/Sync"></folder></configuration>');
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '2', '\r', '\r']);
    assert.equal(r.code, 0, r.shown);
    assert.match(r.shown, new RegExp(`1\\. Syncthing +${tilde('Sync', 'cc-cost')}  beta`));
    assert.match(r.shown, new RegExp(`2\\. Dropbox +${tilde('Dropbox', 'cc-cost')}\\n`));
    assert.match(r.shown, new RegExp(`\\[2/3\\] Where to keep the data {2}✓ ${tilde('Dropbox', 'cc-cost')}`));
    assert.match(r.shown, /\[3\/3\] Claude account/);
    assert.equal(saved(w).syncDir, path.join(w.home, 'Dropbox', 'cc-cost'));
    // the name the folder gives, kept with Enter
    assert.equal(saved(w).accounts![idOf('u.claude')]!.name, 'claude');
    assert.equal(fs.existsSync(timer(w)), false);
    assert.equal(hookInstalled(settingsOf(w)), false);

    // the folder already in use is one of them: offered once, preselected
    const again = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r', '\r', '\r']);
    assert.doesNotMatch(again.shown, /Current folder/);
    assert.match(again.shown, new RegExp(`> 2\\. Dropbox`));
    assert.equal(saved(w).syncDir, path.join(w.home, 'Dropbox', 'cc-cost'));
});

test('setup: another folder typed: Enter goes back to the menu, a relative path is refused, ~ is the home folder', async () => {
    const w = home();
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '1', '\r', '\r', 'yes\r', '~/Shared/cc\r', '\r', '\r']);
    assert.equal(r.code, 0, r.shown);
    assert.ok(r.shown.includes(fill(en.setup.notAPath, { answer: 'yes' })));
    assert.equal(saved(w).syncDir, path.join(w.home, 'Shared', 'cc'));
});

test('setup: the current folder is offered first and kept with Enter; so is the current server, whose data cannot be read', async () => {
    const elsewhere = tempDir('cc-cost-elsewhere-');
    const w = home({ '.claude': 'claude_max' }, { syncDir: elsewhere });
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r', '\r', '\r']);
    assert.equal(r.code, 0, r.shown);
    assert.match(r.shown, /1\. Current folder/);
    assert.equal(saved(w).syncDir, elsewhere);

    const s = home({ '.claude': 'claude_max' }, { remote: 'pi@host:data' }, '');
    const run = await drive(s, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r', '\r', '\r'], { deps: { runner: down } });
    assert.match(run.shown, /1\. SSH +pi@host:data/);
    assert.match(run.shown, /Where to keep the data {2}✓ SSH {2}pi@host:data/);
    // the names given on other machines are not known, and the setup goes on; the first sync then stops
    assert.equal(run.code, 1);
    assert.equal(run.err, unreachable + '\n' + unreachable);
    assert.deepEqual(saved(s), { remote: 'pi@host:data', lang: 'en', accounts: { [idOf('u.claude')]: { name: 'claude', plan: 'max5x' } }, setup: true });
});

test('setup: the server reached but its command failing: said without a hint', async () => {
    const tar = 'tar: data: Cannot open';
    const broken = async (): Promise<RunResult> => ({ status: 1, stdout: Buffer.alloc(0), stderr: tar });
    const s = home({ '.claude': 'claude_max' }, { remote: 'pi@host:data' }, '');
    const run = await drive(s, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r', '\r', '\r'], { deps: { runner: broken } });
    assert.equal(run.err.split('\n')[0], fill(en.remoteFailed, { remote: 'pi@host:data', reason: tar }), run.err);
});

test('setup: the usage from before accounts kept apart: an earlier choice no longer known is dropped', async () => {
    const w = home({ '.claude': 'claude_max' }, { unassigned: 'gone' });
    fs.writeFileSync(path.join(w.data, 'test-host.json'), JSON.stringify({ host: 'test-host', days: { '2026-08-01': { 'claude-opus-5': [1, 0, 0, 0, 1, 1] } } }));
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r', '\r', '\r', '\r']);
    assert.equal(r.code, 0, r.shown + r.err);
    assert.ok(r.shown.includes(fill(en.setup.unassignedIntro, { n: 1 })), r.shown);
    assert.equal(saved(w).unassigned, undefined);
});

test('setup: a server typed: not an address, a port in the wrong place, unreachable with and without a hint, again, back, save anyway', async () => {
    const w = home({}, undefined, '');
    const probes: string[][] = [];
    const answers = [
        { status: 255, stderr: refused },
        { status: 1, stderr: 'boom' },
        { status: 255, stderr: refused },
    ];
    const runner = async (args: string[]): Promise<RunResult> => {
        if (args.at(-1) !== 'true') return down();
        probes.push(args);
        return { stdout: Buffer.alloc(0), ...answers.shift()! };
    };
    const keys = ['\r', '2', 'nonsense\r', 'pi@host:22:data\r', 'pi@host:data\r', '\r', '3', '\r', '\r', 'pi@host:data\r', '2'];
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], keys, { deps: { runner } });
    assert.ok(r.shown.includes(fill(en.setup.remoteInvalid, { remote: 'nonsense' })));
    assert.ok(r.shown.includes(fill(en.setup.remotePort, { remote: 'pi@host:22:data' })));
    assert.ok(r.shown.includes('✗ ' + fill(en.setup.connectFailed, { reason: refused }) + '\n  ' + en.sshHint.refused));
    assert.ok(r.shown.includes('✗ ' + fill(en.setup.connectFailed, { reason: 'boom' }) + '\n'));
    assert.equal(probes.length, 3);
    assert.deepEqual(probes[0], ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10', 'pi@host', 'true']);
    assert.equal(saved(w).remote, 'pi@host:data');
    assert.equal(r.code, 1, 'the first sync cannot reach it');

    // a server that answers
    const ok = home({}, undefined, '');
    const fine = async (args: string[]): Promise<RunResult> => (args.at(-1) === 'true' ? { status: 0, stdout: Buffer.alloc(0), stderr: '' } : down());
    const c = await drive(ok, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '2', 'pi@host:data\r'], { deps: { runner: fine } });
    assert.ok(c.shown.includes('✓ ' + fill(en.setup.connected, { remote: 'pi@host:data' })));
    assert.equal(saved(ok).remote, 'pi@host:data');
});

test('setup: accounts named and priced: a sponsored seat, a Team seat at its own price, no login, a name given on another machine; the usage from before accounts given to one', async () => {
    const folders = { '.claude': 'claude_max', '.claude-work': 'claude_team', '.claude-api': null };
    const w = home(folders);
    saveConfig(w.file, { claudeDirs: Object.keys(folders).map((n) => dir(w, n)) });
    // another machine named this login's account Office
    const other = claudeDir({ 'b.jsonl': [call('9', { sessionId: 'other-s' })] });
    fs.writeFileSync(path.join(other, '.claude.json'), login('u.claude', 'claude_max'));
    await sync20({ syncDir: w.data, machine: 'other-pc', lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [other], accounts: { [idOf('u.claude')]: { name: 'Office' } } });
    // two days this machine synced before accounts were told apart (cc-cost.mjs's file)
    const day = { 'claude-opus-5': [1, 0, 0, 0, 1, 1] };
    fs.writeFileSync(path.join(w.data, 'test-host.json'), JSON.stringify({ host: 'test-host', updated: '2026-08-03T00:00:00Z', days: { '2026-08-01': day, '2026-08-02': day } }));
    const keys = [
        '\r', '\r', '\r', // language, where, all three folders
        '\r', '6', // Office kept, sponsored
        'Work\r', '7', '\r', '7', 'abc\r', '$12,5\r', // Work: another price, back, again, not an amount, $12.5
        'API\r', '4', // no login: Team Standard
        '2', // the earlier usage is Work's
    ];
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], keys);
    assert.equal(r.code, 0, r.shown + r.err);
    assert.match(r.shown, /\[3\/6\] Claude Code folders to read {2}✓ /);
    assert.match(r.shown, /Plan found in its login: Max 5x\. /);
    assert.match(r.shown, /Plan found in its login: Team Standard {2}beta\. /);
    assert.match(r.shown, /Plan found in its login: none {2}beta\. /);
    assert.match(r.shown, /Name, like Personal or Work \(Enter: Office\)/);
    assert.match(r.shown, /Office: plan {2}✓ Sponsored \/ free/);
    assert.ok(r.shown.includes(fill(en.setup.badPrice, { value: 'abc' })));
    assert.match(r.shown, /Work: plan {2}✓ Team Standard · \$12\.5/);
    assert.match(r.shown, /API: plan {2}✓ Team Standard {2}beta/);
    assert.match(r.shown, /\[7\/7\] Usage from before accounts were told apart {2}✓ Work/);
    assert.ok(r.shown.includes(fill(en.setup.unassignedIntro, { n: 2 })));
    const config = saved(w);
    const work = idOf('u.claude-work');
    assert.deepEqual(config.accounts, {
        [idOf('u.claude')]: { name: 'Office', plan: 'free' },
        [work]: { name: 'Work', plan: 'teamStandard', price: 12.5 },
        [folderAccountId('test-host', '.claude-api')]: { name: 'API', plan: 'teamStandard' },
    });
    assert.equal(config.unassigned, work);
    assert.deepEqual(config.claudeDirs, Object.keys(folders).map((n) => dir(w, n)));
});

test('setup: in a terminal without a Claude folder, no account is asked; with --lang and --sync-dir, neither is their question', async () => {
    const w = world();
    const r = await drive(w, ['setup', '--no-schedule', '--no-hook', '--offline'], ['\r', '\r']);
    assert.equal(r.code, 0);
    assert.match(r.shown, /\[2\/3\] Where/, 'one account step is counted until the folders are known');
    assert.doesNotMatch(r.shown, /Claude account/);
    assert.equal(r.err, en.noClaudeDirs);

    const h = home();
    const target = tempDir('cc-cost-target-');
    saveConfig(h.file, { remote: 'pi@host:data' });
    const f = await drive(h, ['setup', '--lang', 'tr', '--sync-dir', target, '--no-schedule', '--no-hook', '--offline'], ['\r', '\r']);
    assert.equal(f.code, 0, f.shown);
    assert.match(f.shown, new RegExp(`\\[1/1\\] ${tr.setup.stepAccount.replace('{folder}', tilde('.claude'))}`));
    assert.deepEqual({ lang: saved(h).lang, syncDir: saved(h).syncDir, remote: saved(h).remote }, { lang: 'tr', syncDir: target, remote: undefined });
});

test('setup: the schedule and the hook declined; a schedule that fails, a hook already there; from npx neither', async () => {
    const w = home();
    const r = await drive(w, ['setup', '--offline'], ['\r', '\r', '\r', '\r', '2', '2']);
    assert.equal(r.code, 0);
    assert.match(r.shown, /Sync every day at 10:23 {2}✓ No/);
    assert.match(r.shown, /Sync when a Claude Code session ends {2}✓ No/);
    assert.equal(fs.existsSync(timer(w)), false);
    assert.equal(hookInstalled(settingsOf(w)), false);

    const harness = { node: '/usr/bin/node', script: path.join(w.home, 'src', 'cli', 'bin.ts') };
    installHook(harness, settingsOf(w));
    const failing = await cli(w, ['setup', '--yes', '--offline'], { deps: { exec: fakeSystem('linux', { fail: ['enable'] }).sys.exec } });
    assert.equal(failing.code, 0);
    assert.ok(failing.out.includes('✗ ' + fill(en.setup.scheduleFailed, { reason: 'enable failed' })), failing.out);
    assert.ok(failing.out.includes('✓ ' + fill(en.setup.hookKept, { file: settingsOf(w) })), failing.out);

    const n = home();
    const npx = { node: '/usr/bin/node', script: '/home/me/.npm/_npx/1/node_modules/@ugurcandede/cc-cost/dist/cli.js' };
    const e = await cli(n, ['setup', '--yes', '--offline'], { deps: { self: npx } });
    assert.ok(e.out.includes(en.setup.npx));
    assert.equal(fs.existsSync(timer(n)), false);
    assert.equal(hookInstalled(settingsOf(n)), false);
});

test('setup twice from a checkout in a folder not named cc-cost: the hook is found, and there is one', async () => {
    const w = home();
    const checkout = { node: '/usr/bin/node', script: '/srv/tools/x/src/cli/bin.ts' };
    for (const run of ['first', 'again']) {
        const r = await cli(w, ['setup', '--yes', '--offline', '--no-schedule'], { deps: { self: checkout } });
        assert.equal(r.code, 0, run + r.err);
        assert.ok(r.out.includes('✓ ' + fill(run === 'first' ? en.setup.hookAdded : en.setup.hookKept, { file: settingsOf(w) })), run + r.out);
    }
    assert.ok(hookInstalled(settingsOf(w)));
    assert.equal(JSON.parse(fs.readFileSync(settingsOf(w), 'utf8')).hooks.SessionEnd.length, 1);
});

test('setup on Windows: the hook in PowerShell\'s form with no Git Bash, in sh\'s once there is one; ours either way, so one hook', async () => {
    const w = home();
    const checkout = { node: 'C:\\nodejs\\node.exe', script: 'D:\\tools\\x\\src\\cli\\bin.ts' };
    const setup = () => cli(w, ['setup', '--yes', '--offline', '--no-schedule'], { deps: { self: checkout }, io: { platform: 'win32' } });
    const hooks = () => JSON.parse(fs.readFileSync(settingsOf(w), 'utf8')).hooks.SessionEnd.flatMap((e: { hooks: object[] }) => e.hooks);
    const said = (r: { out: string }, line: string) => assert.ok(r.out.includes('✓ ' + fill(line, { file: settingsOf(w) })), r.out);
    said(await setup(), en.setup.hookAdded);
    assert.deepEqual(hooks(), [{ type: 'command', command: "& 'C:/nodejs/node.exe' 'D:/tools/x/src/cli/bin.ts' sync --quiet --from-hook", shell: 'powershell', timeout: 60 }]);
    said(await setup(), en.setup.hookKept);

    const bash = path.join(w.home, 'Git', 'bin', 'bash.exe');
    fs.mkdirSync(path.dirname(bash), { recursive: true });
    fs.writeFileSync(bash, '');
    w.env.CLAUDE_CODE_GIT_BASH_PATH = bash;
    said(await setup(), en.setup.hookUpdated);
    assert.deepEqual(hooks(), [{ type: 'command', command: "'C:/nodejs/node.exe' 'D:/tools/x/src/cli/bin.ts' sync --quiet --from-hook", timeout: 60 }]);
    said(await setup(), en.setup.hookKept);
});

test("setup over 2.0's hook: the hook is updated in place, and said so", async () => {
    const w = home();
    const old = `"/usr/bin/node" "${path.join(w.home, 'gone', 'cc-cost', 'dist', 'cli.js').replaceAll('\\', '/')}" sync --quiet`;
    fs.mkdirSync(path.dirname(settingsOf(w)), { recursive: true });
    fs.writeFileSync(settingsOf(w), JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: old, timeout: 60 }] }] } }));
    const r = await cli(w, ['setup', '--yes', '--offline', '--no-schedule'], { deps: { self } });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes('✓ ' + fill(en.setup.hookUpdated, { file: settingsOf(w) })), r.out);
    assert.equal(r.out.includes(fill(en.setup.hookAdded, { file: settingsOf(w) })), false);
    const hooks = JSON.parse(fs.readFileSync(settingsOf(w), 'utf8')).hooks.SessionEnd.flatMap((e: { hooks: { command: string }[] }) => e.hooks);
    assert.equal(hooks.length, 1);
    assert.notEqual(hooks[0].command, old);
});

test('setup without a terminal (--yes, a pipe): nothing asked; the first synced folder, every Claude folder, the schedule and the hook', async () => {
    const w = home({ '.claude': 'claude_max', '.claude-work': null });
    fs.mkdirSync(dir(w, 'Dropbox'));
    const r = await cli(w, ['setup', '--yes', '--offline'], { deps: { exec: linux(), self } });
    assert.equal(r.code, 0, r.err);
    const config = saved(w);
    assert.deepEqual(config, {
        lang: 'en', syncDir: path.join(w.home, 'Dropbox', 'cc-cost'), claudeDirs: [dir(w, '.claude'), dir(w, '.claude-work')].sort(), setup: true,
        machine: 'test-host', machineId: config.machineId,
    });
    const lines = r.out.split('\n');
    assert.match(lines[0]!, /^cc-cost \S+ setup$/);
    assert.ok(lines.includes('✓ ' + fill(en.setup.saved, { file: w.file })));
    assert.ok(lines.some((l) => l.startsWith('✓ ' + fill(en.setup.scheduled, { what: timer(w) }))), r.out);
    for (const name of ['.claude', '.claude-work']) assert.ok(lines.includes('✓ ' + fill(en.setup.hookAdded, { file: settingsOf(w, name) })));
    assert.ok(lines.includes(en.setup.firstSync));
    assert.ok(lines.includes(fill(en.scanned, { machine: 'test-host', files: 2, dupes: 0 })));
    assert.ok(fs.readFileSync(timer(w).replace(/timer$/, 'service'), 'utf8').includes(`"${self.script}" sync --quiet`), 'the schedule starts this copy');

    // a place already set is kept; with none and no synced folder, this machine only; a language already set is kept
    const s = home({}, { remote: 'pi@host:data', lang: 'tr' });
    await cli(s, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline']);
    assert.deepEqual({ ...saved(s), machine: undefined, machineId: undefined }, { remote: 'pi@host:data', lang: 'tr', setup: true, machine: undefined, machineId: undefined });
    const l = world();
    await cli(l, ['setup', '--no-schedule', '--no-hook', '--no-sync', '--quiet', '--offline']);
    assert.deepEqual(saved(l), { lang: 'en', setup: true });
});

test('setup without XDG_CONFIG_HOME: ~/.config/claude is found beside ~/.claude*', async () => {
    const w = world();
    delete w.env.XDG_CONFIG_HOME;
    for (const d of [path.join('.config', 'claude'), '.claude-x']) fs.mkdirSync(path.join(w.home, d, 'projects'), { recursive: true });
    assert.equal((await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline'])).code, 0);
    const config = JSON.parse(fs.readFileSync(path.join(w.home, '.config', 'cc-cost', 'config.json'), 'utf8')) as Config;
    assert.deepEqual(config.claudeDirs!.sort(), [path.join(w.home, '.claude-x'), path.join(w.home, '.config', 'claude')]);
});

test('setup --no-sync: saved, then the summary of what is stored, without a scan line', async () => {
    const w = home();
    const r = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline']);
    assert.equal(r.code, 0);
    assert.ok(r.out.endsWith(en.setup.firstSync + '\n\n' + en.noData + '\n\n' + en.pageNotBuilt), r.out);
});

test('setup --remove: in a terminal it asks first (Yes removes, No and q keep); without one it removes at once; nothing there says so', async () => {
    const w = home();
    const exec = linux();
    const install = async () => assert.equal((await cli(w, ['setup', '--yes', '--no-sync', '--offline'], { deps: { exec } })).code, 0);
    await install();
    const installed = () => fs.existsSync(timer(w)) && hookInstalled(settingsOf(w));
    assert.ok(installed());
    for (const key of ['2', 'q']) {
        const kept = await drive(w, ['setup', '--remove'], [key], { deps: { exec } });
        assert.equal(kept.code, 0);
        assert.ok(kept.shown.includes('· ' + en.setup.scheduleItem));
        assert.ok(kept.shown.includes('· ' + fill(en.setup.hookItem, { file: path.join('~', '.claude', 'settings.json') })));
        assert.ok(kept.shown.endsWith(en.setup.keptAll + '\n'), kept.shown);
        assert.ok(installed());
    }
    const removed = await drive(w, ['setup', '--remove'], ['\r'], { deps: { exec } });
    assert.match(removed.shown, /Remove these\? {2}✓ Yes/);
    assert.ok(removed.shown.includes('✓ ' + fill(en.setup.removed, { what: timer(w) })));
    assert.ok(removed.shown.includes('✓ ' + fill(en.setup.removed, { what: settingsOf(w) })));
    assert.equal(fs.existsSync(timer(w)), false);
    assert.equal(hookInstalled(settingsOf(w)), false);
    assert.deepEqual(await cli(w, ['setup', '--remove'], { deps: { exec } }), { code: 0, out: en.setup.nothingToRemove, err: '' });

    // only the hook: only it is listed
    installHook(self, settingsOf(w));
    const hook = await drive(w, ['setup', '--remove'], ['\r'], { deps: { exec } });
    assert.doesNotMatch(hook.shown, new RegExp(en.setup.scheduleItem));
    assert.deepEqual(hook.shown.match(/^✓ .*$/gm), ['✓ ' + fill(en.setup.removed, { what: settingsOf(w) })]);

    await install();
    const r = await cli(w, ['setup', '--remove'], { deps: { exec } });
    assert.deepEqual(r.out.split('\n'), ['✓ ' + fill(en.setup.removed, { what: timer(w) }), '✓ ' + fill(en.setup.removed, { what: settingsOf(w) })]);
    assert.equal(installed(), false);
});

test('setup: an error that is not a cancel stops it, nothing saved; the first sync stopped by one after the save', async () => {
    const w = home({}, { remote: 'pi@host:data' }, '');
    const boom = () => Promise.reject(new Error('boom'));
    await assert.rejects(drive(w, ['setup', '--no-schedule', '--no-hook'], ['\r', '\r'], { deps: { runner: boom } }), /boom/);
    assert.deepEqual(saved(w), { remote: 'pi@host:data' });
    await assert.rejects(cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline'], { deps: { runner: boom } }), /boom/);
    assert.deepEqual(saved(w), { remote: 'pi@host:data', lang: 'en', setup: true });
});

test('setup: a damaged file of this machine stops the first sync with its message and exit 1, after the save', async () => {
    const w = home(undefined, { machine: 'desk' });
    fs.mkdirSync(path.join(w.data, 'machines'));
    fs.writeFileSync(path.join(w.data, ...headerPath('desk').split('/')), 'not an archive');
    const r = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline']);
    assert.equal(r.code, 1);
    assert.equal(r.err, fill(en.archiveError.damaged, { file: headerPath('desk') }));
    assert.equal(saved(w).setup, true);
});

// ---------- config: the settings menu

test('config in a terminal: the menu; language, hidden project names, time zone, where, Claude folders saved at once; Done leaves', async () => {
    const w = home({ '.claude': 'claude_max', '.claude-work': null }, { syncDir: tempDir('cc-cost-old-') });
    const keys = [
        '1', '2', // language: Türkçe
        '7', '1', // hide project names: Yes
        '6', 'Mars/Base\r', 'Europe/Istanbul\r', // time zone: not one, then one
        '2', KEY.down, KEY.down, KEY.down, '\r', // where: this machine only
        '3', KEY.space, KEY.down, KEY.space, '\r', // Claude folders: ~/.claude unticked, ~/.claude-work ticked
        '8', // Done
    ];
    const r = await drive(w, ['config'], keys);
    assert.equal(r.code, 0, r.shown);
    assert.match(r.shown, new RegExp(`Settings · ${tilde('xdg', 'cc-cost', 'config.json')}`));
    assert.match(r.shown, new RegExp(`Ayarlar · ${tilde('xdg', 'cc-cost', 'config.json')}`), 'the menu in the language just chosen');
    assert.ok(r.shown.includes(fill(tr.settingsMenu.badTimezone, { tz: 'Mars/Base' })));
    assert.deepEqual(saved(w), { lang: 'tr', anonymizeProjects: true, timezone: 'Europe/Istanbul', claudeDirs: [dir(w, '.claude-work')] });
    assert.deepEqual(fs.readdirSync(w.data), [], 'the menu syncs nothing');
});

test('config menu: accounts as given (own price, sponsored, a Team guess, an unknown plan, none); Back changes nothing; one renamed; the earlier usage given and taken back', async () => {
    const folders = { '.claude': 'claude_max', '.claude-free': null, '.claude-team': 'claude_team', '.claude-odd': null, '.claude-none': null };
    const w = home(folders);
    const free = folderAccountId('test-host', '.claude-free');
    const odd = folderAccountId('test-host', '.claude-odd');
    const none = folderAccountId('test-host', '.claude-none');
    const max = idOf('u.claude');
    saveConfig(w.file, {
        machine: 'test-host', claudeDirs: Object.keys(folders).map((n) => dir(w, n)),
        accounts: { [max]: { name: 'Home', plan: 'max5x', price: 90 }, [free]: { name: 'Free', plan: 'free' }, [odd]: { name: 'Odd', plan: 'enterprise' }, [none]: { name: 'None' } },
        unassigned: 'gone',
    });
    fs.writeFileSync(path.join(w.data, 'test-host.json'), JSON.stringify({ host: 'test-host', days: { '2026-08-01': { 'claude-opus-5': [1, 0, 0, 0, 1, 1] } } }));
    const keys = [
        '4', '7', // accounts, Back
        '4', '1', 'Main\r', '\r', '\r', '2', // Home: renamed Main; its own price preselected, Enter, back; Max 5x
        '4', '6', '1', // the earlier usage: Main's
        '4', '6', '6', // and kept apart again
        'q',
    ];
    const r = await drive(w, ['config'], keys);
    assert.equal(r.code, 0, r.shown);
    assert.match(r.shown, /Claude accounts +Home, Free, claude-team, Odd, None/);
    assert.match(r.shown, /1\. Home +Max 5x · \$90 {2}/);
    assert.match(r.shown, /2\. Free +Sponsored \/ free {2}/);
    assert.match(r.shown, /3\. claude-team +Team Standard beta {2}/);
    assert.match(r.shown, /4\. Odd +enterprise {2}/);
    assert.match(r.shown, /5\. None +– {2}/);
    assert.match(r.shown, /6\. Usage from before accounts +Keep them apart/);
    assert.match(r.shown, /6\. Usage from before accounts +Main/);
    assert.match(r.shown, /Main: plan {2}✓ Max 5x/);
    const config = saved(w);
    assert.deepEqual(config.accounts![max], { name: 'Main', plan: 'max5x' });
    assert.equal(config.unassigned, undefined);
});

test('config menu: the machine renamed as config set machine does, its files moved; a bad name asked again, Enter keeps it; a name taken, a rename running, a server down said and the menu goes on', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    await data20('mid', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'mid-s' })] }), w.data);
    const id = saved(w).machineId;
    const r = await drive(w, ['config'], ['5', 'a/b\r', '\r', '5', 'mid\r', '5', 'desk\r', 'q']);
    assert.equal(r.code, 0, r.shown);
    assert.match(r.shown, /Machine name +test-host/);
    assert.ok(r.shown.includes(en.settingsMenu.machineNote));
    assert.ok(r.shown.includes(fill(en.configCheck.machine, { value: 'a/b' })));
    assert.ok(r.shown.includes(fill(en.archiveError.exists, { machine: 'mid' })));
    assert.match(r.shown, /Machine name +desk/);
    assert.deepEqual({ machine: saved(w).machine, machineId: saved(w).machineId }, { machine: 'desk', machineId: id });
    const files = Object.keys(snapshot(w.data)).map((f) => f.replace(/\\/g, '/'));
    assert.ok(files.includes(headerPath('desk')) && files.includes(monthPath('desk', '2026-09')));
    assert.equal(files.some((f) => f.includes('test-host')), false);

    fs.writeFileSync(path.join(w.configDir, 'rename.lock'), NOW.toISOString());
    const busy = await drive(w, ['config'], ['5', 'pc\r', 'q']);
    assert.ok(busy.shown.includes(en.renameBusy));
    assert.equal(saved(w).machine, 'desk');

    const s = world({ config: { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk' }, data: '' });
    const before = fs.readFileSync(s.file, 'utf8');
    const off = await drive(s, ['config'], ['5', 'pc\r', 'q'], { deps: { runner: down } });
    assert.equal(off.err, unreachable, 'the account names: said once');
    assert.ok(off.shown.includes(unreachable), 'the rename');
    assert.equal(fs.readFileSync(s.file, 'utf8'), before);

    // before the first sync there is no name to keep
    const fresh = world();
    const n = await drive(fresh, ['config'], ['5', '\r', 'q']);
    assert.match(n.shown, /Machine name +–/);
    assert.match(n.shown, /Machine name \(Enter: keep –\)/);
    assert.equal(fs.existsSync(fresh.file), false);
});

test('config menu: a new place for the data takes this machine\'s data with it; one refused is said, the config as it was, and the menu goes on', async () => {
    const a = tempDir('cc-cost-old-'), b = tempDir('cc-cost-new-');
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })], config: { syncDir: a }, data: '' });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    const r = await drive(w, ['config'], ['2', '2', b + '\r', '8']);
    assert.equal(r.code, 0, r.shown);
    assert.ok(r.shown.includes(fill(en.move.moved, { machine: 'test-host', from: a, to: b, n: 2 })), r.shown);
    assert.equal(saved(w).syncDir, b);
    assert.ok(fs.existsSync(path.join(b, ...headerPath('test-host').split('/'))));

    const s = world({ config: { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk' }, data: '' });
    const before = fs.readFileSync(s.file, 'utf8');
    const off = await drive(s, ['config'], ['2', '4', '8'], { deps: { runner: down } });
    assert.equal(off.code, 0);
    assert.ok(off.shown.includes(fill(en.move.unreachable, { reason: unreachable })), off.shown);
    assert.equal(fs.readFileSync(s.file, 'utf8'), before);
});

test('config menu: a language without texts shows its code; q in a question goes back to the menu; any other error stops it', async () => {
    const w = world();
    saveConfig(w.file, { lang: 'de', syncDir: w.home });
    const r = await drive(w, ['config'], ['1', 'q', '4', '1', 'q']);
    assert.equal(r.code, 0);
    assert.match(r.shown, /Language +de/);
    assert.match(r.shown, /Where the data is kept +~\n/);
    assert.match(r.shown, /Claude accounts\n.*\n> 1\. Back\n/, 'no account, no earlier usage: only Back');
    assert.match(r.shown, /Claude Code folders +–/);
    assert.match(r.shown, /Claude accounts +–/);
    assert.match(r.shown, /> 1\. English/, 'English preselected');
    assert.deepEqual(saved(w), { lang: 'de', syncDir: w.home });

    const boom = (args: string[]) => (args.at(-1) === 'true' ? Promise.reject(new Error('boom')) : down());
    await assert.rejects(drive(w, ['config'], ['2', '3', 'pi@host:data\r'], { deps: { runner: boom } }), /boom/);
});

test('settingsMenu: a rename that fails another way stops the menu', async () => {
    const w = world({ config: { machine: 'desk' } });
    const t = terminal();
    const io: Io = {
        out: (s) => t.output.write(s + '\n'), err: () => {}, env: w.env, platform: 'linux', now: () => NOW, interactive: true, color: false,
        input: t.input, output: t.output,
    };
    const ctx = createContext(['config'], io);
    const menu = settingsMenu(wizard(ctx, { self, exec: linux(), uid: 501, hostname: () => 'test-host' }, () => createContext(['config'], io)), async () => {
        throw new Error('boom');
    });
    menu.catch(() => {});
    for (const k of ['5', 'pc\r']) {
        while (!t.input.listenerCount('keypress')) await tick();
        t.input.write(k);
        await tick();
    }
    await assert.rejects(menu, /boom/);
});

test('the menus swallow only a cancel: any other error from a question stops setup --remove and the settings menu', async () => {
    // a terminal that fails as a question starts
    const broken = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { throw new Error('boom'); }, ref() {}, unref() {} });
    const io = { interactive: true, input: broken, output: terminal().output };
    const w = home();
    installHook(self, settingsOf(w));
    await assert.rejects(cli(w, ['setup', '--remove'], { io, deps: { exec: linux() } }), /boom/);
    assert.ok(hookInstalled(settingsOf(w)), 'nothing removed');
    await assert.rejects(cli(w, ['config'], { io }), /boom/);
});

test('setup: a home folder that does not exist has no Claude folders in it', async () => {
    const w = world();
    w.env.HOME = path.join(w.home, 'gone');
    assert.equal((await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline'])).code, 0);
    assert.deepEqual(saved(w), { lang: 'en', setup: true });
});

// ---------- the real terminal: cc-cost spawned with test/fake-tty.mjs

test('setup spawned in a terminal: drawn and answered through the process\'s own streams; q cancels', async () => {
    const h = tempDir('cc-cost-wizard-');
    const claude = path.join(h, '.claude');
    fs.mkdirSync(path.join(claude, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(claude, '.claude.json'), login('u', 'claude_max'));
    const env = {
        ...process.env, HOME: h, USERPROFILE: h, APPDATA: path.join(h, 'AppData'), XDG_CONFIG_HOME: path.join(h, '.config'),
        LOCALAPPDATA: path.join(h, 'AppData', 'Local'), CLAUDE_CONFIG_DIR: claude, CC_COST_DIR: path.join(h, 'data'), CC_COST_TASK: 'cc-cost-test', NO_COLOR: '1',
        CI: '1', // no statistics: nothing recorded or said, as in test/cli/e2e.test.ts
    };
    // each key sent after 400 ms of silence
    const spawned = (args: string[], keys: string[]) => new Promise<{ code: number | null; out: string }>((resolve) => {
        const bin = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');
        const p = spawn(process.execPath, ['--import', pathToFileURL(path.join(import.meta.dirname, '..', 'fake-tty.mjs')).href, bin, ...args, '--offline'], { env });
        let out = '', i = 0, timer: NodeJS.Timeout | undefined;
        const next = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                if (i < keys.length) p.stdin.write(keys[i++]!), next();
            }, 400);
        };
        p.stdout.on('data', (d) => { out += d; next(); });
        p.stderr.on('data', (d) => { out += d; });
        const kill = setTimeout(() => p.kill(), 60_000);
        p.on('exit', (code) => { clearTimeout(timer); clearTimeout(kill); resolve({ code, out: stripVTControlCharacters(out) }); });
        next();
    });
    const file = configFile(env, process.platform);
    const r = await spawned(['setup', '--no-schedule', '--no-hook'], ['\r', '\r', 'Work\r', '\r']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Language {2}✓ English/);
    assert.match(r.out, /This machine only/);
    assert.match(r.out, /Work: plan {2}✓ Max 5x/);
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(Object.values(config.accounts), [{ name: 'Work', plan: 'max5x' }]);
    assert.equal(config.setup, true);

    const before = fs.readFileSync(file, 'utf8');
    const q = await spawned(['setup', '--no-schedule', '--no-hook'], ['q']);
    assert.equal(q.code, 0, q.out);
    assert.match(q.out, /Setup cancelled/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
});
