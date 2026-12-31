import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, mock, test } from 'node:test';
import { promisify } from 'node:util';
import { encode, INDEX } from '../../src/archive/files.ts';
import {
    afterCommand, analyticsFile, analyticsState, batch, ENDPOINT, endpoint, flush, hashMachine, honourDnt, machineId, record, recordSetup, uuid7, where, type Event,
} from '../../src/cli/analytics.ts';
import { configDir, loadConfig, saveConfig, type Config } from '../../src/cli/config.ts';
import { createContext, type Io } from '../../src/cli/context.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { tr } from '../../src/i18n/tr.ts';
import { installHook } from '../../src/setup/hook.ts';
import type { Exec } from '../../src/setup/schedule.ts';
import { accountId } from '../../src/scan/accounts.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { cli, data20, world, type World } from './harness.ts';

const execFileAsync = promisify(execFile);

const vectors = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'beacon', name), 'utf8'));
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---------- a fake Worker on this computer: the batches it got, answered with `status` (none: never answers)

const got: { app: string; events: Event[]; [k: string]: unknown }[] = [];
let status: number | undefined = 204;
let onRequest: () => void = () => {};
const hanging: http.ServerResponse[] = [];
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
        got.push(JSON.parse(body));
        onRequest();
        if (status !== undefined) res.writeHead(status).end();
        else hanging.push(res);
    });
});
let url = '';
before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/events`;
});
after(() => {
    server.closeAllConnections();
    server.close();
});

// ---------- a run's context on a home of its own, analytics on unless the env says otherwise

const noExec: Exec = () => ({ status: 1, stdout: '', stderr: 'no process in tests' });

interface Opts {
    argv?: string[];
    env?: Record<string, string | undefined>;
    config?: Config;
    interactive?: boolean;
    platform?: NodeJS.Platform;
}

function machine(opts: Opts = {}) {
    const w = world({ config: opts.config });
    const clock = { now: new Date('2026-09-12T12:00:00Z') };
    const err: string[] = [];
    const io: Io = {
        out: () => {}, err: (s) => err.push(s), env: { ...w.env, CI: '', CC_COST_ANALYTICS_URL: url, ...opts.env }, platform: opts.platform ?? 'linux',
        now: () => clock.now, interactive: opts.interactive ?? true, color: false, input: {} as Io['input'], output: {} as Io['output'],
    };
    const ctx = (argv = opts.argv ?? []) => createContext(argv, io, {});
    const stored = () => JSON.parse(fs.readFileSync(analyticsFile(ctx()), 'utf8'));
    return { w, io, clock, err, ctx, stored };
}
type Machine = ReturnType<typeof machine>;

// A run of `command`: recorded, then flushed
async function runOf(m: Machine, command = 'daily', argv?: string[]) {
    const c = m.ctx(argv);
    honourDnt(c);
    record(c, command, { exec: noExec });
    await flush(c, noExec);
    return c;
}

const sent = () => got.splice(0);

// ---------- on and off

test('analyticsState: CI, then DO_NOT_TRACK, then the config turn it off; --offline is on, not sent now', () => {
    const state = (env: Opts['env'], config?: Config, argv?: string[]) => analyticsState(machine({ env, config, argv }).ctx());
    assert.deepEqual(state({}), { on: true });
    assert.deepEqual(state({}, {}, ['--offline']), { on: true, reason: 'offline' });
    assert.deepEqual(state({}, { analytics: true }), { on: true });
    assert.deepEqual(state({}, { analytics: false }, ['--offline']), { on: false, reason: 'config' });
    assert.deepEqual(state({ DO_NOT_TRACK: '1' }, { analytics: true }), { on: false, reason: 'dnt' });
    assert.deepEqual(state({ DO_NOT_TRACK: 'yes' }), { on: false, reason: 'dnt' });
    assert.deepEqual(state({ CI: 'true', DO_NOT_TRACK: '1' }, { analytics: false }), { on: false, reason: 'ci' });
    for (const v of ['0', 'false', '']) assert.deepEqual(state({ DO_NOT_TRACK: v }), { on: true }, `DO_NOT_TRACK=${JSON.stringify(v)}`);
    assert.deepEqual(state({ CI: '' }), { on: true }, 'an empty CI');
});

test('DO_NOT_TRACK is saved into the config once, said once on stderr (not with --json or --quiet), and kept by a later save', () => {
    const m = machine({ env: { DO_NOT_TRACK: '1' }, config: { lang: 'tr' } });
    const c = m.ctx();
    honourDnt(c);
    assert.deepEqual(loadConfig(m.w.file).config, { lang: 'tr', analytics: false });
    assert.deepEqual(m.err, [tr.analytics.dnt]);
    saveConfig(m.w.file, { ...c.config, timezone: 'UTC' });
    assert.equal(loadConfig(m.w.file).config.analytics, false, "the command's own save keeps it");
    honourDnt(m.ctx());
    assert.equal(m.err.length, 1, 'said once');

    for (const flag of ['--json', '--quiet']) {
        const q = machine({ env: { DO_NOT_TRACK: '1' }, argv: [flag] });
        honourDnt(q.ctx());
        assert.equal(loadConfig(q.w.file).config.analytics, false);
        assert.deepEqual(q.err, []);
    }
    for (const env of [{ CI: '1', DO_NOT_TRACK: '1' }, {}]) {
        const n = machine({ env });
        honourDnt(n.ctx());
        assert.equal(fs.existsSync(n.w.file), false, 'CI, or no DO_NOT_TRACK: no save');
    }
});

test('off: nothing recorded or sent, and analytics.json (queue, counts, ids) removed', async () => {
    const offs: ((m: Machine) => void)[] = [
        (m) => (m.io.env.CI = '1'),
        (m) => (m.io.env.DO_NOT_TRACK = '1'),
        (m) => saveConfig(m.w.file, { analytics: false }),
    ];
    for (const off of offs) {
        const m = machine();
        await runOf(m, 'daily', ['--offline']);
        assert.equal(fs.existsSync(analyticsFile(m.ctx())), true);
        off(m);
        await runOf(m);
        recordSetup(m.ctx(), noExec);
        assert.equal(fs.existsSync(analyticsFile(m.ctx())), false, String(off));
    }
    assert.deepEqual(sent(), []);
});

// ---------- recording

test('the daily event: once a local day, at its first run, with the counts since the last one, which then start again', async () => {
    const m = machine({ config: { timezone: 'Europe/Istanbul' }, argv: ['--offline'] });
    m.clock.now = new Date('2026-09-12T20:58:00Z'); // 23:58 in Istanbul
    await runOf(m, 'daily');
    await runOf(m, 'sync');
    await runOf(m, 'sync');
    let s = m.stored();
    assert.deepEqual(s.queue.map((e: Event) => e.props.commands), [{ daily: 1 }]);
    assert.deepEqual(s.counts, { sync: 2 });
    assert.equal(s.recordedDay, '2026-09-12');

    m.clock.now = new Date('2026-09-12T21:01:00Z'); // 00:01 the next day there, still the 12th in UTC
    await runOf(m, 'status');
    s = m.stored();
    assert.deepEqual(s.queue.map((e: Event) => e.props.commands), [{ daily: 1 }, { sync: 2, status: 1 }]);
    assert.deepEqual(s.counts, {});
    assert.equal(s.recordedDay, '2026-09-13');
    assert.equal(s.queue[1].ts, Date.parse('2026-09-12T21:01:00Z'));
    assert.match(s.installId, /^[0-9a-f-]{36}$/);
    assert.equal(fs.statSync(analyticsFile(m.ctx())).mode & 0o777, process.platform === 'win32' ? fs.statSync(analyticsFile(m.ctx())).mode & 0o777 : 0o600);
});

// A Claude Code folder, logged in to `accountUuid` on a plan when given
function claudeFolder(accountUuid?: string, organizationType?: string) {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'projects'));
    if (accountUuid) fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid, organizationType } }));
    return dir;
}
const hook = (dir: string) => installHook({ node: '/n', script: '/s/cc-cost/dist/cli.js' }, path.join(dir, 'settings.json'));

test('the daily event\'s properties: setup facts and counts, nothing else', () => {
    const claude = [claudeFolder('u1', 'claude_max'), claudeFolder('u1', 'claude_max'), claudeFolder()];
    const m = machine({ config: { lang: 'tr', claudeDirs: claude, syncDir: '/Users/x/Library/CloudStorage/Dropbox/cc-cost' }, argv: ['--offline'] });
    delete m.io.env.CC_COST_DIR;
    for (const dir of claude.slice(0, 2)) hook(dir);
    const c = m.ctx();
    record(c, 'daily', { exec: noExec, index: encode(INDEX, { machines: ['a', 'b'], old: ['b', 'c'] }) });
    const [e] = m.stored().queue as Event[];
    assert.equal(e!.name, 'cc_cost_daily');
    assert.deepEqual(e!.props, {
        mode: 'folder', sync_service: 'dropbox', machines: 3, accounts: 2, claude_folders: 3, plans: ['max5x'], schedule: false, hook: false,
        lang: 'tr', commands: { daily: 1 },
    });
    assert.equal(e!.app_version, c.pkg.version);
    assert.match(e!.uuid, UUID7);
    assert.match(e!.session_id, UUID7);

    // plans given in setup win over the login's; unknown plan keys and languages are left out; a damaged index says nothing
    const id = accountId('u1');
    const one = claudeFolder('u1', 'claude_max');
    hook(one);
    const n = machine({ config: { lang: 'de', accounts: { [id]: { plan: 'free' } } }, env: { CLAUDE_CONFIG_DIR: one }, argv: ['--offline'] });
    record(n.ctx(), '', { exec: noExec, index: 'damaged' });
    assert.deepEqual((n.stored().queue as Event[])[0]!.props, {
        mode: 'folder', sync_service: 'other', accounts: 1, claude_folders: 1, plans: ['free'], schedule: false, hook: true, commands: { '': 1 },
    });
    const o = machine({ config: { accounts: { [id]: { plan: 'enterprise' } } }, env: { CLAUDE_CONFIG_DIR: claudeFolder('u1', 'claude_pro') }, argv: ['--offline'] });
    record(o.ctx(), 'daily', { exec: noExec });
    assert.deepEqual((o.stored().queue as Event[])[0]!.props.plans, []);
});

test('mode and sync_service: ssh, this machine only, or a folder by the service its path suggests', () => {
    const at = (syncDir: string | ((configDir: string) => string) | undefined, remote?: string) => {
        const m = machine();
        delete m.io.env.CC_COST_DIR;
        saveConfig(m.w.file, { syncDir: typeof syncDir === 'function' ? syncDir(m.w.configDir) : syncDir, remote });
        return where(m.ctx());
    };
    assert.deepEqual(at(undefined, 'me@host:cc'), { mode: 'ssh', sync_service: 'none' });
    assert.deepEqual(at(undefined), { mode: 'local', sync_service: 'none' });
    assert.deepEqual(at((dir) => path.join(dir, 'data')), { mode: 'local', sync_service: 'none' }, 'the default folder, named');
    const cases: [string, string][] = [
        ['/Users/x/Library/CloudStorage/Dropbox/cc-cost', 'dropbox'],
        ['/Users/x/Dropbox (Personal)/cc-cost', 'dropbox'],
        ['C:\\Users\\x\\Dropbox\\cc-cost', 'dropbox'],
        ['/home/x/dropbox/cc-cost', 'dropbox'],
        ['/Users/x/Library/Mobile Documents/com~apple~CloudDocs/cc-cost', 'icloud'],
        ['C:\\Users\\x\\iCloudDrive\\cc-cost', 'icloud'],
        ['/Users/x/Library/CloudStorage/OneDrive-Personal/cc-cost', 'onedrive'],
        ['C:\\Users\\x\\OneDrive\\cc-cost', 'onedrive'],
        ['/Users/x/Library/CloudStorage/GoogleDrive-x@example.com/My Drive/cc-cost', 'gdrive'],
        ['C:\\Users\\x\\Google Drive\\cc-cost', 'gdrive'],
        ['/home/x/GoogleDrive/cc-cost', 'gdrive'],
        ['/home/x/Sync/cc-cost', 'other'],
        ['D:\\shared\\cc-cost', 'other'],
    ];
    for (const [dir, service] of cases) assert.deepEqual(at(dir), { mode: 'folder', sync_service: service }, dir);
});

test('the first-run line: once, on stderr, only in a terminal and not with --json or --quiet; nothing is sent before it', async () => {
    for (const opts of [{ interactive: false }, { argv: ['--json'] }, { argv: ['--quiet'] }]) {
        const m = machine(opts);
        await runOf(m);
        assert.deepEqual(m.err, []);
        assert.equal(m.stored().shown, false);
        assert.equal(m.stored().queue.length, 1, 'recorded meanwhile');
    }
    assert.deepEqual(sent(), [], 'nothing sent before the line');
    const m = machine();
    await runOf(m);
    m.clock.now = new Date('2026-09-13T12:00:00Z');
    await runOf(m);
    assert.deepEqual(m.err, [en.analytics.notice], 'once');
    assert.equal(sent().length, 2);
    const t = machine({ config: { lang: 'tr' } });
    await runOf(t);
    assert.deepEqual(t.err, [tr.analytics.notice]);
    sent();
});

test('recordSetup: a cc_cost_setup event with the mode and automation; setup always shows the line, but not with --quiet', () => {
    const m = machine({ config: { remote: 'me@host:cc' }, interactive: false });
    delete m.io.env.CC_COST_DIR;
    recordSetup(m.ctx(), noExec);
    assert.deepEqual(m.err, [en.analytics.notice]);
    const s = m.stored();
    assert.equal(s.shown, true);
    assert.deepEqual(s.queue.map((e: Event) => [e.name, e.props]), [['cc_cost_setup', { mode: 'ssh', sync_service: 'none', schedule: false, hook: false }]]);
    recordSetup(m.ctx(), noExec);
    assert.equal(m.stored().queue.length, 2, 'every completed setup');
    const q = machine({ argv: ['--quiet'] });
    recordSetup(q.ctx(), noExec);
    assert.deepEqual(q.err, []);
    assert.equal(q.stored().shown, false);
});

test('the queue holds 30 events at most, the oldest dropped; events the Worker would refuse and a damaged file are dropped', async () => {
    const m = machine({ argv: ['--offline'], interactive: false });
    for (let i = 0; i < 32; i++) {
        m.clock.now = new Date(Date.UTC(2026, 8, 1 + i, 12));
        await runOf(m);
    }
    const s = m.stored();
    assert.equal(s.queue.length, 30);
    assert.equal(s.queue[0].ts, Date.UTC(2026, 8, 3, 12), 'the first two went');

    const file = analyticsFile(m.ctx());
    const good = s.queue[29];
    fs.writeFileSync(file, JSON.stringify({ ...s, shown: 'yes', counts: [], queue: [good, null, { ...good, name: '' }, { ...good, ts: null }, { ...good, props: [] }, { ...good, name: 7 }] }));
    m.clock.now = new Date(Date.UTC(2026, 9, 10, 12));
    await runOf(m);
    const t = m.stored();
    assert.deepEqual(t.queue.slice(0, 1), [good]);
    assert.equal(t.queue.length, 2);
    assert.equal(t.shown, false);
    assert.equal(t.installId, s.installId);
    for (const text of ['{ nope', '[]', JSON.stringify({ v: 2, installId: 'x' }), JSON.stringify({ v: 1 }), JSON.stringify({ v: 1, installId: 'i' })]) {
        fs.writeFileSync(file, text);
        record(m.ctx(), 'daily', { exec: noExec });
        const u = m.stored();
        assert.equal(u.installId === s.installId, false, text);
        assert.ok(u.queue.length <= 1, text);
    }
});

// ---------- ids

test('machineId: beacon\'s hash of the hardware id, on each system, "" when it does not say', () => {
    for (const c of vectors('machine_id.json').cases) assert.equal(hashMachine(c.raw), c.machine_id);
    assert.equal(hashMachine('  \n'), '');
    const raw = '8F0C1B6E-3A2D-4C5B-9E7F-1A2B3C4D5E6F';
    const id = '2b0f529265bce60d2be3eb111112169f';
    const calls: unknown[] = [];
    const exec = (stdout: string): Exec => (cmd, args, input, opts) => (calls.push([cmd, args, input, opts]), { status: 0, stdout, stderr: '' });
    assert.equal(machineId('darwin', exec(`+-o J316sAP  <class IOPlatformExpertDevice>\n    "IOPlatformUUID" = "${raw}"\n`)), id);
    assert.deepEqual(calls.pop(), ['ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], undefined, { timeout: 2000 }]);
    assert.equal(machineId('win32', exec(`\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${raw.toLowerCase()}\r\n`)), id);
    assert.deepEqual(calls.pop(), ['reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], undefined, { timeout: 2000 }]);
    for (const p of ['darwin', 'win32'] as const) assert.equal(machineId(p, noExec), '', 'a failed or timed-out command');
    const files: Record<string, string> = { '/var/lib/dbus/machine-id': raw + '\n' };
    const read = (f: string) => {
        if (!(f in files)) throw new Error('ENOENT');
        return files[f]!;
    };
    assert.equal(machineId('linux', noExec, read), id, 'dbus\'s, when /etc has none');
    files['/etc/machine-id'] = '\n';
    assert.equal(machineId('linux', noExec, read), id, 'an empty one is skipped');
    files['/etc/machine-id'] = '0b9e2f3c-aaaa-bbbb-cccc-000000000000';
    assert.equal(machineId('linux', noExec, read), '889eaf102c445face21b3500640516ff');
    assert.equal(machineId('linux', noExec, () => {
        throw new Error('ENOENT');
    }), '');
    assert.match(machineId('linux', noExec), /^([0-9a-f]{32})?$/, 'the real files: an id or nothing');
});

test('uuid7: version 7, its time in the first 48 bits, unique', () => {
    const ms = Date.parse('2026-09-12T12:00:00Z');
    const a = uuid7(ms), b = uuid7(ms);
    assert.match(a, UUID7);
    assert.notEqual(a, b);
    assert.equal(parseInt(a.replace(/-/g, '').slice(0, 12), 16), ms);
});

// ---------- sending

test('the endpoint: beacon-api, or CC_COST_ANALYTICS_URL only when it is on this computer', () => {
    assert.equal(ENDPOINT, 'https://beacon-api.ugurcan-dede.workers.dev/v1/events');
    assert.equal(endpoint({}), ENDPOINT);
    assert.equal(endpoint({ CC_COST_ANALYTICS_URL: '' }), ENDPOINT);
    for (const ok of ['http://localhost/v1/events', 'http://127.0.0.1:8787/v1/events']) assert.equal(endpoint({ CC_COST_ANALYTICS_URL: ok }), ok);
    for (const no of ['https://example.com/v1/events', 'http://localhost.example.com/', 'http://localhost@example.com/', 'http://127.0.0.1:1', 'http://10.0.0.1/'])
        assert.equal(endpoint({ CC_COST_ANALYTICS_URL: no }), ENDPOINT, no);
});

test('the batch: beacon\'s fields, UUIDv7 ids, sent_at, the machine as context', async () => {
    const v = vectors('events.json');
    const m = machine();
    await runOf(m);
    const [b] = sent();
    assert.deepEqual(Object.keys(b!).sort(), [...v.batch_fields].sort());
    assert.equal(b!.app, 'cc-cost');
    assert.match(b!.install_id as string, /^[0-9a-f-]{36}$/);
    assert.match(b!.machine_id as string, /^([0-9a-f]{32})?$/);
    assert.equal(b!.sent_at, m.clock.now.getTime());
    const ctx = b!.context as Record<string, unknown>;
    for (const k of Object.keys(ctx)) assert.ok([...v.context_fields, 'node_version'].includes(k), k);
    assert.deepEqual({ ...ctx, os_version: typeof ctx.os_version, arch: typeof ctx.arch, locale: typeof ctx.locale, node_version: typeof ctx.node_version }, {
        app_version: m.ctx().pkg.version, os: 'Linux', os_version: 'string', arch: 'string', locale: 'string', node_version: 'string', lib: 'cc-cost',
        lib_version: m.ctx().pkg.version,
    });
    assert.match(ctx.locale as string, /^[a-z]+(_[A-Za-z0-9]+)*$/);
    for (const e of b!.events) {
        assert.deepEqual(Object.keys(e).sort(), [...v.event_fields].sort());
        assert.match(e.uuid, UUID7);
        assert.match(e.session_id, UUID7);
    }
    // the OS by name; macOS's version from sw_vers, else the kernel's
    const c = machine({ platform: 'darwin' }).ctx();
    const s = { v: 1 as const, installId: 'i', shown: true, counts: {}, queue: [] };
    const exec = (status: number, stdout: string): Exec => (cmd, args) => (assert.deepEqual([cmd, args], ['sw_vers', ['-productVersion']]), { status, stdout, stderr: '' });
    assert.deepEqual([batch(c, s, exec(0, '26.1\n')).context.os, batch(c, s, exec(0, '26.1\n')).context.os_version], ['macOS', '26.1']);
    assert.notEqual(batch(c, s, exec(1, '')).context.os_version, '');
    assert.equal(batch(machine({ platform: 'win32' }).ctx(), s, noExec).context.os, 'Windows');
    assert.equal(batch(machine({ platform: 'freebsd' }).ctx(), s, noExec).context.os, 'freebsd');
    assert.equal(batch(c, s, noExec).machine_id, '');
});

test('sending: once a local day; accepted clears the queue, a refused batch (400, 413, 422) is dropped, anything else is kept for the next day', async () => {
    const m = machine();
    await runOf(m);
    assert.equal(sent().length, 1);
    assert.deepEqual(m.stored().queue, []);
    assert.equal(m.stored().sentDay, '2026-09-12');
    recordSetup(m.ctx(), noExec);
    await runOf(m);
    assert.deepEqual(sent(), [], 'one request a day: the setup event waits for tomorrow');

    for (const answer of [500, 429, 403]) {
        status = answer;
        m.clock.now = new Date(m.clock.now.getTime() + 864e5);
        await runOf(m);
        assert.equal(sent().length, 1);
        await runOf(m);
        assert.deepEqual(sent(), [], 'a failure waits for the next day');
    }
    assert.equal(m.stored().queue.length, 4, 'the setup event and three days, kept');
    for (const answer of [400, 413, 422]) {
        status = answer;
        m.clock.now = new Date(m.clock.now.getTime() + 864e5);
        await runOf(m);
        assert.equal(sent()[0]!.events.length, answer === 400 ? 5 : 1);
        assert.deepEqual(m.stored().queue, [], `${answer}: dropped`);
    }
    status = 204;
});

test('sending: no answer within 3 s keeps the queue; neither does a server that is not there; events recorded meanwhile stay', async () => {
    const m = machine();
    status = undefined;
    const start = Date.now();
    await runOf(m);
    assert.ok(Date.now() - start < 4500);
    for (const res of hanging.splice(0)) res.destroy();
    status = 204;
    assert.equal(sent().length, 1);
    assert.equal(m.stored().queue.length, 1);

    const gone = machine({ env: { CC_COST_ANALYTICS_URL: 'http://127.0.0.1:9/v1/events' } });
    await runOf(gone);
    assert.equal(gone.stored().queue.length, 1);

    // a run meanwhile: its event stays; a run that turned it off: nothing written back
    const n = machine();
    await runOf(n, 'daily', ['--offline']);
    onRequest = () => recordSetup(n.ctx(), noExec);
    await flush(n.ctx(), noExec);
    assert.deepEqual(n.stored().queue.map((e: Event) => e.name), ['cc_cost_setup']);
    const o = machine();
    await runOf(o, 'daily', ['--offline']);
    onRequest = () => fs.rmSync(analyticsFile(o.ctx()));
    o.clock.now = new Date(o.clock.now.getTime() + 864e5);
    await flush(o.ctx(), noExec);
    assert.equal(fs.existsSync(analyticsFile(o.ctx())), false);
    onRequest = () => {};
    sent();
});

test('nothing is sent offline, from the hook\'s sync, before the line, or with nothing queued', async () => {
    const m = machine();
    await runOf(m, 'sync', ['sync', '--quiet', '--from-hook']);
    await runOf(m, 'daily', ['--offline']);
    assert.deepEqual(sent(), []);
    assert.equal(m.stored().queue.length, 1);
    await flush(machine().ctx(), noExec);
    const n = machine();
    await runOf(n);
    sent();
    n.clock.now = new Date('2026-09-13T12:00:00Z');
    await flush(n.ctx(), noExec);
    assert.deepEqual(sent(), [], 'an empty queue');
});

test('in tests the default endpoint is never reached: a flush to it fails closed, without throwing, and keeps the queue', async () => {
    const m = machine({ env: { CC_COST_ANALYTICS_URL: undefined } });
    await runOf(m);
    assert.deepEqual(sent(), []);
    assert.equal(m.stored().queue.length, 1);
    assert.equal(m.stored().sentDay, '2026-09-12');
    assert.equal(process.env.DO_NOT_TRACK, '1', 'test/isolate.mjs sets DO_NOT_TRACK for every process a test starts');
});

// ---------- through the command line

// A world whose runs have statistics on, sent to the fake Worker
function onWorld(opts: Parameters<typeof world>[0] = {}) {
    const w = world(opts);
    delete w.env.CI;
    w.env.CC_COST_ANALYTICS_URL = url;
    return w;
}
const storedOf = (w: World) => JSON.parse(fs.readFileSync(path.join(w.configDir, 'analytics.json'), 'utf8'));
const tty = { io: { interactive: true } };

test('a run: counted after its command, known commands only, the line in a terminal, then sent; --help, --version and an unknown command record nothing', async () => {
    const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    for (const argv of [['--help'], ['--version'], ['nope'], ['daily', '--json', '--csv']]) await cli(w, argv);
    assert.equal(fs.existsSync(path.join(w.configDir, 'analytics.json')), false);
    assert.equal((await cli(w, ['daily', '--since', 'x', '--offline'])).code, 1);
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    assert.deepEqual(storedOf(w).queue.map((e: Event) => e.props.commands), [{ daily: 1 }], 'a refused run counts too');
    assert.deepEqual(storedOf(w).counts, { sync: 1 });
    const r = await cli(w, ['--offline'], tty);
    assert.equal(r.err, en.analytics.notice);
    assert.deepEqual(sent(), [], 'offline');
    await cli(w, ['status'], tty);
    const [b] = sent();
    assert.deepEqual(b!.events.map((e) => [e.name, e.props.commands]), [['cc_cost_daily', { daily: 1 }]]);
    assert.deepEqual(storedOf(w).counts, { sync: 1, summary: 1, status: 1 }, 'the bare command counts as summary');
});

test('machines: from the index the command read or wrote, left out when it read none', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const w = onWorld({ claude: [claude] });
    await cli(w, ['config', 'set', 'lang', 'en']);
    assert.equal('machines' in storedOf(w).queue[0].props, false, 'config reads no store');
    const n = onWorld({ claude: [claude], data: await data20('old-pc', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] })) });
    await cli(n, ['sync', '--offline']);
    assert.equal(storedOf(n).queue[0].props.machines, 2, 'written by the sync: this machine and the one on the 2.0 form');
    const o = onWorld({ data: n.data });
    await cli(o, ['daily', '--no-sync', '--offline']);
    assert.equal(storedOf(o).queue[0].props.machines, 2, 'read by a report');
});

test('setup: a cc_cost_setup event with the place just saved, the line said, and sent with the daily event', async () => {
    const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    delete w.env.CC_COST_DIR;
    const r = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync']);
    assert.equal(r.code, 0);
    assert.equal(r.err, en.analytics.notice, 'setup says it, without a terminal too');
    const [b] = sent();
    assert.deepEqual(b!.events.map((e) => [e.name, e.props.mode, e.props.sync_service]), [['cc_cost_setup', 'local', 'none'], ['cc_cost_daily', 'local', 'none']]);
    assert.deepEqual(b!.events[0]!.props, { mode: 'local', sync_service: 'none', schedule: false, hook: false });
    await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--sync-dir', path.join(w.home, 'Dropbox', 'cc-cost')]);
    assert.deepEqual(storedOf(w).queue.map((e: Event) => [e.name, e.props.mode, e.props.sync_service]), [['cc_cost_setup', 'folder', 'dropbox']],
        'every setup; sent the next day');
    const cancelled = onWorld();
    await cli(cancelled, ['setup', '--remove']);
    assert.equal(storedOf(cancelled).queue.length, 1, 'setup --remove: the daily event only');
    assert.deepEqual(sent(), []);
});

test('the hook\'s sync records and counts, but never sends', async () => {
    const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    await cli(w, ['status', '--offline'], tty);
    await cli(w, ['sync', '--quiet', '--from-hook'], tty);
    assert.deepEqual(sent(), []);
    assert.deepEqual(storedOf(w).queue.map((e: Event) => e.props.commands), [{ status: 1 }]);
    assert.deepEqual(storedOf(w).counts, { sync: 1 });
    await cli(w, ['sync', '--quiet']);
    assert.equal(sent().length, 1, 'the scheduled sync sends');
});

test('DO_NOT_TRACK through the command line: saved once with its line, nothing recorded; config set analytics; status says on or off and why', async () => {
    const w = onWorld();
    w.env.DO_NOT_TRACK = '1';
    const first = await cli(w, ['status'], tty);
    assert.ok(first.err.startsWith(en.analytics.dnt), first.err);
    assert.match(first.out, new RegExp(`${en.status.analytics} +${en.analytics.off} \\(${en.analytics.why.dnt}\\)`));
    assert.equal(loadConfig(w.file).config.analytics, false);
    assert.equal((await cli(w, ['status'], tty)).err, '', 'said once');
    assert.equal(fs.existsSync(path.join(w.configDir, 'analytics.json')), false);
    const on = await cli(w, ['config', 'set', 'analytics', 'true']);
    assert.deepEqual(on, { code: 0, out: 'analytics = true\n' + fill(en.analytics.stillOff, { reason: en.analytics.why.dnt }), err: '' });
    assert.equal(loadConfig(w.file).config.analytics, true);
    assert.ok((await cli(w, ['status'])).err.startsWith(en.analytics.dnt));
    assert.equal(loadConfig(w.file).config.analytics, false, 'the next run under DO_NOT_TRACK saves it off again');

    delete w.env.DO_NOT_TRACK;
    assert.equal((await cli(w, ['config', 'set', 'analytics', 'true'])).out, 'analytics = true');
    assert.equal(JSON.parse((await cli(w, ['status', '--json'])).out).analytics.on, true);
    assert.deepEqual(JSON.parse((await cli(w, ['status', '--json', '--offline'])).out).analytics, { on: true, reason: 'offline' });
    assert.match((await cli(w, ['status', '--lang', 'tr'])).out, new RegExp(`${tr.status.analytics} +${tr.analytics.on}$`));
    assert.match((await cli(w, ['status', '--offline'])).out, new RegExp(`${en.analytics.on} \\(${en.analytics.why.offline}\\)`));
    assert.deepEqual(await cli(w, ['config', 'set', 'analytics', 'false']), { code: 0, out: 'analytics = false', err: '' });
    assert.deepEqual(JSON.parse((await cli(w, ['status', '--json'])).out).analytics, { on: false, reason: 'config' });
    assert.equal(fs.existsSync(path.join(w.configDir, 'analytics.json')), false);
    w.env.CI = 'true';
    assert.equal((await cli(w, ['config', 'set', 'analytics', 'true'])).out, 'analytics = true\n' + fill(en.analytics.stillOff, { reason: en.analytics.why.ci }));
    assert.deepEqual(await cli(w, ['config', 'set', 'analytics', 'yes']), { code: 1, out: '', err: fill(en.configCheck.analytics, { value: 'yes', list: 'true, false' }) });
    assert.deepEqual(sent(), []);
});

test('the batches of a full fixture hold no path, name, id of the archive, cost or token count', async () => {
    const odd = { input_tokens: 7771, output_tokens: 8881, cache_read_input_tokens: 99991, cache_creation_input_tokens: 6661 };
    const claude = claudeDir({ 'secret-session.jsonl': [
        call('1', { cwd: 'Q:\\Projects\\zebra-secret-app', sessionId: 'sess-zebra' }, odd),
        call('2', { cwd: 'Q:\\Projects\\zebra-secret-app', sessionId: 'sess-zebra', timestamp: '2026-09-11T10:00:00.000Z' }, odd),
    ] });
    fs.writeFileSync(path.join(claude, '.claude.json'), JSON.stringify({
        oauthAccount: { accountUuid: 'acct-zebra-uuid', organizationUuid: 'org-zebra-uuid', organizationType: 'claude_max', emailAddress: 'zebra@example.com', displayName: 'Zebra Person' },
    }));
    const id = accountId('acct-zebra-uuid', 'org-zebra-uuid');
    const data = path.join(tempDir(), 'Dropbox', 'Zebra Secret Folder', 'cc-cost');
    const w = onWorld({ claude: [claude], data, config: { machine: 'zebra-macbook', accounts: { [id]: { name: 'Zebra Work', plan: 'max5x', price: 99.5 } } } });
    await cli(w, ['sync'], tty);
    const report = (await cli(w, ['daily', '--json', '--no-sync', '--offline'])).out;
    await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline', '--sync-dir', data]);
    await cli(w, ['status'], { io: { interactive: true, now: () => new Date('2026-09-13T12:00:00Z') } });
    const batches = sent();
    assert.deepEqual(batches.map((b) => b.events.map((e) => e.name)), [['cc_cost_daily'], ['cc_cost_setup', 'cc_cost_daily']]);

    const strings: string[] = [], numbers: number[] = [];
    const walk = (v: unknown): void => {
        if (typeof v === 'string') strings.push(v);
        else if (typeof v === 'number') numbers.push(v);
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (strings.push(k), walk(x));
    };
    walk(batches);
    const forbidden = ['zebra', 'Zebra', 'secret', 'Secret', 'Projects', 'sess-', 'msg-', 'req-', 'example.com', 'acct-', 'org-', 'test-host',
        loadConfig(w.file).config.machineId!, id, path.basename(claude), '/', '\\'];
    for (const s of strings) for (const f of forbidden) assert.equal(s.includes(f), false, `"${s}" holds "${f}"`);
    const reported = new Set<number>();
    JSON.parse(report, (_, v) => (typeof v === 'number' && !(Number.isInteger(v) && v < 100) && reported.add(v), v));
    assert.ok(reported.size > 5, 'the report has costs and token counts to look for');
    for (const n of [...reported, ...Object.values(odd), 99.5]) assert.equal(numbers.includes(n), false, `${n}`);
});

test('a spawned cc-cost with no statistics settings of its own sends nothing: DO_NOT_TRACK reaches it from test/isolate.mjs', async () => {
    const home = tempDir('cc-cost-e2e-home-');
    const base = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), APPDATA: path.join(home, 'AppData') };
    const config = configDir(base, process.platform);
    fs.mkdirSync(config, { recursive: true });
    const bin = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');
    // status fetches nothing else: the child has no preload limiting its network
    const spawned = (env: Record<string, string>) => {
        fs.writeFileSync(path.join(config, 'analytics.json'), JSON.stringify({ v: 1, installId: 'i', shown: true, counts: {}, queue: [] }));
        return execFileAsync(process.execPath, [bin, 'status'], { env: { ...base, CC_COST_ANALYTICS_URL: url, CI: '', ...env }, timeout: 30_000 });
    };
    const off = await spawned({});
    assert.ok(off.stderr.includes(en.analytics.dnt), off.stderr);
    assert.deepEqual(sent(), []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(config, 'config.json'), 'utf8')).analytics, false);
    // the same run without DO_NOT_TRACK reaches the fake Worker: the check above would have seen a request
    fs.rmSync(path.join(config, 'config.json'));
    const start = Date.now();
    await spawned({ DO_NOT_TRACK: '' });
    assert.equal(sent().length, 1);
    assert.ok(Date.now() - start < 10_000, 'the send does not hold the process');
});

// ---------- statistics never break a command

test('a config folder that cannot be written: the command\'s output and exit code as with statistics off, nothing printed', {
    skip: process.platform === 'win32' ? 'no POSIX modes' : process.getuid?.() === 0 ? 'root writes anyway' : false,
}, async () => {
    const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    w.env.CI = '1';
    await cli(w, ['sync', '--offline']);
    const argv = ['daily', '--no-sync', '--offline'];
    const baseline = await cli(w, argv, tty);
    delete w.env.CI;
    fs.chmodSync(w.configDir, 0o500);
    try {
        assert.deepEqual(await cli(w, argv, tty), baseline);
        w.env.DO_NOT_TRACK = '1';
        assert.deepEqual(await cli(w, argv, tty), baseline, 'DO_NOT_TRACK that cannot be saved: not said either');
    } finally {
        fs.chmodSync(w.configDir, 0o700);
    }
    assert.equal(fs.existsSync(path.join(w.configDir, 'analytics.json')), false);
    assert.equal(loadConfig(w.file).config.analytics, undefined);
});

test('a file system that throws, or a probe that throws while the batch is built: nothing printed, nothing thrown, nothing sent', async () => {
    const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    w.env.CI = '1';
    await cli(w, ['sync', '--offline']);
    delete w.env.CI;
    // a report in a terminal, and setup, which says the line without one; each as it ran with statistics off just before
    const runs: [string[], typeof tty | undefined][] = [[['daily', '--no-sync', '--offline'], tty], [['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline'], undefined]];
    const real = fs.renameSync;
    const full = () => mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        if (String(to).endsWith('analytics.json')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        return real(from, to);
    });
    try {
        for (const [argv, opts] of runs) {
            w.env.CI = '1';
            const baseline = await cli(w, argv, opts);
            delete w.env.CI;
            const disk = full();
            assert.deepEqual(await cli(w, argv, opts), baseline, argv.join(' '));
            disk.mock.restore();
        }
        // a send due, and its write failing
        const m = machine();
        await runOf(m, 'daily', ['--offline']);
        mock.method(fs, 'renameSync', () => {
            throw new Error('EACCES');
        });
        await flush(m.ctx(), noExec);
        record(m.ctx(), 'daily', { exec: noExec });
        recordSetup(m.ctx(), noExec);
    } finally {
        mock.restoreAll();
    }
    assert.deepEqual(sent(), []);
    // macOS's sw_vers throwing while the batch is built: kept for the next day
    const d = machine({ platform: 'darwin' });
    await runOf(d, 'daily', ['--offline']);
    await flush(d.ctx(), () => {
        throw new Error('no process');
    });
    assert.deepEqual(sent(), []);
    assert.equal(d.stored().queue.length, 1);
});

test('after a command, a config that no longer reads: nothing counted, nothing thrown', async () => {
    const m = machine();
    await runOf(m, 'daily', ['--offline']);
    const before = fs.readFileSync(analyticsFile(m.ctx()), 'utf8');
    await afterCommand(() => {
        throw new Error('EACCES: config.json');
    }, 'daily', { exec: noExec });
    assert.equal(fs.readFileSync(analyticsFile(m.ctx()), 'utf8'), before);
    assert.deepEqual(sent(), []);
});

test('a schedule Task Scheduler did not confirm in time is left out of the daily event, not sent as absent', () => {
    const m = machine({ platform: 'win32', argv: ['--offline'] });
    record(m.ctx(), 'daily', { exec: () => ({ status: null, stdout: '', stderr: 'ETIMEDOUT', timedOut: true }) });
    const props = (m.stored().queue as Event[])[0]!.props;
    assert.equal('schedule' in props, false);
    assert.equal(props.hook, false);
});

test('doctor is not counted and writes nothing, DO_NOT_TRACK\'s save included', async () => {
    const w = onWorld();
    const r = await cli(w, ['doctor'], tty);
    assert.equal(r.code, 0);
    assert.equal(r.err, '');
    w.env.DO_NOT_TRACK = '1';
    await cli(w, ['doctor', '--json'], tty);
    assert.equal(fs.existsSync(w.configDir), false);
});

test('a config holding only analytics (DO_NOT_TRACK or config set wrote it) is no 2.0 installation: the setup hint stays', async () => {
    for (const how of ['dnt', 'config'] as const) {
        const w = onWorld({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
        if (how === 'dnt') {
            w.env.DO_NOT_TRACK = '1';
            await cli(w, ['status']);
        } else await cli(w, ['config', 'set', 'analytics', 'false']);
        assert.deepEqual(loadConfig(w.file).config, { analytics: false }, how);
        const r = await cli(w, ['--offline']);
        assert.ok(r.out.endsWith(en.setupHint), how);
        assert.equal(loadConfig(w.file).config.setup, undefined, how);
        assert.ok((await cli(w, ['--offline'])).out.endsWith(en.setupHint), `${how}: the next run too`);
    }
});
