import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { headerPath, INDEX } from '../../src/archive/files.ts';
import { loadConfig, saveConfig } from '../../src/cli/config.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { tr } from '../../src/i18n/tr.ts';
import { hookRunner, installHook } from '../../src/setup/hook.ts';
import { Cancelled } from '../../src/setup/prompt.ts';
import { scan } from '../../src/scan/scan.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { cli, NOW, snapshot, world } from './harness.ts';

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
const offline = fill(en.pricesFallback, { reason: en.priceNote.offline, source: 'bundled', date: '2026-12-19' });

test('--help and --version, in the language asked for', async () => {
    const w = world();
    for (const flag of ['--help', '-h']) {
        const r = await cli(w, [flag]);
        assert.equal(r.code, 0);
        assert.equal(r.out, fill(en.help, { version: pkg.version, url: 'https://github.com/ugurcandede/cc-cost' }));
    }
    assert.match((await cli(w, ['--help', '--lang', 'tr'])).out, /^cc-cost .*Kullanım/s);
    for (const flag of ['--version', '-v']) assert.deepEqual(await cli(w, [flag]), { code: 0, out: pkg.version, err: '' });
    assert.equal(fs.existsSync(w.data), true);
    assert.deepEqual(fs.readdirSync(w.data), [], 'nothing synced');
});

test('an unknown command or option, --csv where there is no table, --json with --csv: a message and exit 1', async () => {
    const w = world();
    const refused = async (argv: string[], err: string) => assert.deepEqual(await cli(w, argv), { code: 1, out: '', err });
    await refused(['nope'], fill(en.unknownCommand, { cmd: 'nope' }));
    await refused(['nope', '--lang', 'tr'], fill(tr.unknownCommand, { cmd: 'nope' }));
    await refused(['insights', '--csv'], en.csvUnsupported);
    await refused(['--csv'], en.csvUnsupported);
    await refused(['sync', '--csv'], en.csvUnsupported);
    await refused(['daily', '--json', '--csv'], fill(en.conflict, { a: '--json', b: '--csv' }));
    const option = await cli(w, ['report', '--location']);
    assert.equal(option.code, 1);
    assert.match(option.err, /Unknown option '--location'/, "2.0's report --location is gone");
    assert.equal((await cli(w, ['daily', '--since'])).code, 1, 'a missing value');
    assert.deepEqual(fs.readdirSync(w.data), [], 'refused before anything is read');
});

test('a config file that does not parse: its message, in the language of --lang, and exit 1', async () => {
    const w = world();
    fs.mkdirSync(w.configDir, { recursive: true });
    fs.writeFileSync(w.file, '{ nope');
    assert.deepEqual(await cli(w, ['daily']), { code: 1, out: '', err: fill(en.configInvalid, { file: w.file }) });
    assert.deepEqual(await cli(w, ['daily', '--lang', 'tr']), { code: 1, out: '', err: fill(tr.configInvalid, { file: w.file }) });
    // one that cannot be read at all is not a cc-cost message
    fs.rmSync(w.file);
    fs.mkdirSync(w.file);
    await assert.rejects(cli(w, ['daily']), { code: 'EISDIR' });
});

test('sync prints nothing and writes this machine; the bare command prints the scan line, the summary and the footer', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1'), call('1'), call('2')] })] });
    assert.deepEqual(await cli(w, ['sync', '--offline']), { code: 0, out: '', err: '' });
    assert.deepEqual(Object.keys(snapshot(w.data)).map((f) => f.replace(/\\/g, '/')).sort(), [INDEX, headerPath('test-host'), 'machines/test-host/2026-09.cc-cost']);
    assert.equal(loadConfig(w.file).config.machine, 'test-host');

    const r = await cli(w, ['--offline']);
    assert.equal(r.code, 0);
    assert.equal(r.err, '');
    const lines = r.out.split('\n');
    assert.equal(lines[0], fill(en.scanned, { machine: 'test-host', files: 1, dupes: 1 }));
    assert.match(r.out, /TOTAL \$\d+\.\d\d · 2 API calls · 1 machines/);
    assert.ok(r.out.endsWith(offline + '\n\n' + en.setupHint), r.out);

    const json = JSON.parse((await cli(w, ['--json', '--offline'])).out);
    assert.equal(json.totals.calls, 2);
    assert.deepEqual(Object.keys(json), ['totals', 'months', 'machines', 'accounts', 'models', 'projects']);
    assert.match((await cli(w, ['--offline', '--since', '2026-09-11'])).out, new RegExp(`\n\n${en.noData}\n`));
    assert.deepEqual(await cli(w, ['--offline', '--quiet']), { code: 0, out: '', err: '' });
    assert.deepEqual(await cli(w, ['sync', '--offline', '--quiet']), { code: 0, out: '', err: '' });
});

test('--no-sync: no scan, no scan line, nothing written; a fresh install too', async () => {
    let scans = 0;
    const counted: typeof scan = (dirs, opts) => (scans++, scan(dirs, opts));
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const fresh = await cli(w, ['--no-sync', '--offline'], { deps: { scan: counted } });
    assert.equal(fresh.code, 0);
    assert.equal(fresh.out, '\n' + en.noData + '\n\n' + en.pageNotBuilt + '\n' + offline + '\n\n' + en.setupHint);
    assert.equal(fs.existsSync(w.file), false);
    await cli(w, ['sync', '--offline']);
    const before = snapshot(w.data);
    const r = await cli(w, ['--no-sync', '--offline'], { deps: { scan: counted } });
    assert.equal(scans, 0);
    assert.ok(!r.out.includes('scanned'));
    assert.match(r.out, /1 API calls/);
    assert.deepEqual(snapshot(w.data), before);
});

test('no Claude folder: said on stderr, also with --quiet, and the sync goes on', async () => {
    const w = world();
    assert.deepEqual(await cli(w, ['sync', '--offline', '--quiet']), { code: 0, out: '', err: en.noClaudeDirs });
    assert.ok(fs.existsSync(path.join(w.data, ...headerPath('test-host').split('/'))));
});

test('a rename running: sync says so in one line (none with --quiet), writes nothing and exits 0; a report goes on unsynced', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    fs.mkdirSync(w.configDir, { recursive: true });
    fs.writeFileSync(path.join(w.configDir, 'rename.lock'), NOW.toISOString());
    assert.deepEqual(await cli(w, ['sync', '--offline']), { code: 0, out: '', err: en.renameRunning });
    assert.deepEqual(await cli(w, ['sync', '--offline', '--quiet']), { code: 0, out: '', err: '' });
    const r = await cli(w, ['daily', '--offline', '--json']);
    assert.equal(r.code, 0);
    assert.equal(r.err, en.renameRunning);
    assert.equal(JSON.parse(r.out).totals.calls, 0);
    assert.deepEqual(fs.readdirSync(w.data), []);
});

test('another sync running: this one says so in one line (none with --quiet), writes nothing and exits 0; its lock stays', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    fs.mkdirSync(w.configDir, { recursive: true });
    const lock = path.join(w.configDir, 'sync.lock');
    fs.writeFileSync(lock, NOW.toISOString());
    assert.deepEqual(await cli(w, ['sync', '--offline']), { code: 0, out: '', err: en.syncRunning });
    assert.deepEqual(await cli(w, ['sync', '--offline', '--quiet']), { code: 0, out: '', err: '' });
    const r = await cli(w, ['daily', '--offline', '--json']);
    assert.deepEqual([r.code, r.err, JSON.parse(r.out).totals.calls], [0, en.syncRunning, 0]);
    assert.deepEqual(fs.readdirSync(w.data), []);
    assert.equal(fs.readFileSync(lock, 'utf8'), NOW.toISOString());
});

test("this machine's own damaged file stops the sync with exit 1 and the file's message; nothing is written", async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    await cli(w, ['sync', '--offline']);
    const header = path.join(w.data, ...headerPath('test-host').split('/'));
    fs.writeFileSync(header, 'cut off');
    const before = snapshot(w.data);
    for (const argv of [['sync'], [], ['daily'], ['daily', '--json']]) {
        const r = await cli(w, [...argv, '--offline']);
        assert.deepEqual(r, { code: 1, out: '', err: fill(en.archiveError.damaged, { file: headerPath('test-host') }) }, argv.join(' '));
    }
    assert.deepEqual(snapshot(w.data), before);
    assert.ok(!fs.existsSync(path.join(w.configDir, 'sync.lock')), 'the lock is released');
});

test('an unreachable server: ssh\'s message with a hint, exit 1', async () => {
    const w = world({ config: { remote: 'pi@host:data', machine: 'desk', machineId: 'id-desk' }, claude: [claudeDir({})], data: '' });
    const refused = 'ssh: connect to host host port 22: Connection refused';
    const r = await cli(w, ['daily', '--offline'], { deps: { runner: async () => ({ status: 255, stdout: Buffer.alloc(0), stderr: refused }) } });
    assert.deepEqual(r, { code: 1, out: '', err: fill(en.remoteFailed, { remote: 'pi@host:data', reason: refused }) + '\n  ' + en.sshHint.refused });
});

test('a remote in the config that does not parse: its message and exit 1 for the commands that read the data', async () => {
    const w = world({ config: { remote: 'pi@host:2222:data', machine: 'desk', machineId: 'id-desk' }, claude: [claudeDir({})], data: '' });
    const runner = async () => assert.fail('no ssh for an address that does not parse');
    const bad = fill(en.setup.remoteInvalid, { remote: 'pi@host:2222:data' });
    for (const argv of [['--offline'], ['sync', '--offline'], ['daily', '--offline'], ['daily', '--no-sync', '--offline'], ['pricing', '--offline'], ['forget', 'pc', '--yes']])
        assert.deepEqual(await cli(w, argv, { deps: { runner } }), { code: 1, out: '', err: bad }, argv.join(' '));
});

test('a question cancelled ends with a line saying so on stderr (none with --quiet) and exit 0; any other failure is thrown', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    const deps = { scan: () => Promise.reject(new Cancelled()) };
    assert.deepEqual(await cli(w, ['--offline'], { deps }), { code: 0, out: '', err: en.cancelled });
    assert.deepEqual(await cli(w, ['--offline', '--json'], { deps }), { code: 0, out: '', err: en.cancelled }, 'stdout stays clean for --json');
    assert.deepEqual(await cli(w, ['--offline', '--quiet'], { deps }), { code: 0, out: '', err: '' });
    await assert.rejects(cli(w, ['--offline'], { deps: { scan: () => Promise.reject(new Error('boom')) } }), /boom/);
});

test('update runs with this copy\'s script', async () => {
    const w = world();
    const r = await cli(w, ['update', '--offline']);
    assert.deepEqual(r, { code: 0, out: fill(en.update.manual, { path: path.join(w.home, 'src', 'cli', 'bin.ts') }), err: '' });
});

test('in a terminal a broken hook is healed before the command; without one, nothing is touched', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const settings = path.join(claude, 'settings.json');
    const w = world({ claude: [claude] });
    const gone = { node: path.join(w.home, 'gone', 'node'), script: path.join(w.home, 'gone', 'cli.js') };
    installHook(gone, settings);
    const self = { node: process.execPath, script: path.join(w.home, 'lib', 'node_modules', '@ugurcandede', 'cc-cost', 'dist', 'cli', 'bin.js') };
    const text = fs.readFileSync(settings, 'utf8');

    const piped = await cli(w, ['daily', '--no-sync', '--offline'], { deps: { self } });
    assert.equal(piped.code, 0);
    assert.equal(fs.readFileSync(settings, 'utf8'), text);
    assert.equal(piped.err, '');

    // a terminal on both ends
    const r = await cli(w, ['daily', '--no-sync', '--offline'], { deps: { self }, io: { interactive: true } });
    assert.equal(r.code, 0);
    assert.equal(hookRunner(settings)!.script, self.script.replace(/\\/g, '/'));
    assert.equal(r.err, fill(en.heal.hook, { path: gone.node.replace(/\\/g, '/'), file: settings }));
});

test('bin.ts: the real process, without a terminal, never waits for input', () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const w = world({ claude: [claude] });
    saveConfig(w.file, { setup: true });
    const bin = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');
    const spawn = (...args: string[]) => {
        const r = spawnSync(process.execPath, [bin, ...args], { env: { ...process.env, ...w.env, NO_COLOR: '' }, input: '', encoding: 'utf8', timeout: 60_000 });
        return { code: r.status, out: r.stdout, err: r.stderr };
    };
    assert.deepEqual(spawn('--version'), { code: 0, out: pkg.version + '\n', err: '' });
    assert.deepEqual(spawn('nope'), { code: 1, out: '', err: fill(en.unknownCommand, { cmd: 'nope' }) + '\n' });
    const r = spawn('daily', '--offline');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Date .*\n.*\n2026-09-10 /s);
    assert.ok(!r.out.includes('\x1b['), 'no color in a pipe');
});
