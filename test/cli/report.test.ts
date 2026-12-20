import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import type { Launch } from '../../src/cli/commands/dashboard.ts';
import type { Context } from '../../src/cli/context.ts';
import { pageDue, pageFiles, writePage } from '../../src/cli/page.ts';
import { listenLocal, type After, type Listen } from '../../src/cli/serve.ts';
import { loadConfig } from '../../src/cli/config.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { shQuote } from '../../src/store/remote.ts';
import { spawnRunner, type Runner } from '../../src/store/ssh.ts';
import type { Store } from '../../src/store/store.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { cli, snapshot, world, type CliOptions, type World } from './harness.ts';

// A built page as the build writes it: its version, the 3.0 mark (none on a 2.0 page) and two hashed assets
const html = (version: string, page3 = true) =>
    `<!doctype html>\n<meta name="cc-cost-version" content="${version}">\n${page3 ? '<meta name="cc-cost-page" content="3">\n' : ''}` +
    '<link rel="stylesheet" href="dashboard/style-BBBB.css">\n<script defer src="dashboard/app-AAAA.js"></script>\n';
// The html first: writePage puts it last itself
const page = (version: string) => new Map([['dashboard.html', html(version)], ['dashboard/app-AAAA.js', 'app'], ['dashboard/style-BBBB.css', 'style']]);
const ASSETS = ['dashboard/app-AAAA.js', 'dashboard/style-BBBB.css'];

const posixPaths = (files: Record<string, string>) => Object.keys(files).map((f) => f.replace(/\\/g, '/')).sort();
const read = (dir: string, file = 'dashboard.html') => fs.readFileSync(path.join(dir, file), 'utf8');
const transcripts = () => claudeDir({ 'a.jsonl': [call('1')] });

test('pageFiles: the built page, its assets before the html; none in a checkout never built, or built only in part', () => {
    const dist = tempDir();
    assert.equal(pageFiles(dist), undefined);
    fs.writeFileSync(path.join(dist, 'dashboard.html'), 'page');
    assert.equal(pageFiles(dist), undefined, 'no dashboard/ folder');
    fs.mkdirSync(path.join(dist, 'dashboard'));
    fs.writeFileSync(path.join(dist, 'dashboard', 'app-X.js'), 'js');
    assert.deepEqual([...pageFiles(dist)!], [['dashboard/app-X.js', 'js'], ['dashboard.html', 'page']]);
});

test('pageDue (Review Focus #3): a 2.0 page or none is replaced; a 3.0 page only by a newer version', () => {
    const ours = html('3.1.0');
    assert.equal(pageDue(undefined, ours), true);
    assert.equal(pageDue(html('9.0.0', false), ours), true, "2.0's page, whatever version it names");
    assert.equal(pageDue('<meta name="cc-cost-page" content="3">', ours), true, 'no version');
    assert.equal(pageDue(html('3.0.9'), ours), true);
    assert.equal(pageDue(html('3.1.0-beta.1'), ours), true);
    assert.equal(pageDue(html('3.1.0'), ours), false);
    assert.equal(pageDue(html('3.2.0'), ours), false, 'an older machine never rewrites a newer page');
});

test('writePage: the assets, then the page, through the store; old assets left; read as little as it can', async () => {
    const reads: unknown[] = [];
    const writes: string[][] = [];
    let stored = new Map([['dashboard.html', html('3.0.0')], ['dashboard/app-OLD.js', 'old']]);
    const store: Store = {
        where: 'here',
        read: async (selection) => (reads.push(selection), stored),
        write: async (files) => void writes.push([...files.keys()]),
        remove: async () => assert.fail('nothing is removed'),
    };
    const ctx = { settings: { machine: 'pc' }, store } as unknown as Context;
    await writePage(ctx, page('3.1.0'));
    assert.deepEqual(reads, [{ own: 'pc' }], "this machine's selection holds dashboard.html");
    assert.deepEqual(writes, [[...ASSETS, 'dashboard.html']]);

    stored = new Map([['dashboard.html', html('3.1.0')]]);
    ctx.settings.machine = undefined;
    await writePage(ctx, page('3.1.0'));
    assert.deepEqual(reads.at(-1), 'all', 'no machine yet: everything');
    assert.equal(writes.length, 1, 'the same version: nothing written');

    await writePage(ctx, page('3.1.0'), new Map());
    assert.equal(reads.length, 2, 'the files given: nothing read');
    assert.equal(writes.length, 2);
});

test('the bare command and sync write the page after the sync; the summary names it; never over a newer page', async () => {
    const w = world({ claude: [transcripts()] });
    const deps = { pageFiles: () => page('3.1.0') };
    const where = '\n' + fill(en.dashboard, { file: path.join(w.data, 'dashboard.html') }) + '\n';
    assert.deepEqual(await cli(w, ['sync', '--offline'], { deps }), { code: 0, out: '', err: '' });
    assert.equal(read(w.data), html('3.1.0'));
    for (const a of ASSETS) assert.equal(read(w.data, a), a.includes('app') ? 'app' : 'style');

    fs.writeFileSync(path.join(w.data, 'dashboard.html'), html('3.2.0'));
    await cli(w, ['sync', '--offline'], { deps });
    const r = await cli(w, ['--offline'], { deps });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(where), r.out);
    assert.equal(read(w.data), html('3.2.0'), 'a newer page stays');

    fs.writeFileSync(path.join(w.data, 'dashboard.html'), html('9.0.0', false));
    await cli(w, ['--offline'], { deps });
    assert.equal(read(w.data), html('3.1.0'), "2.0's page replaced");

    fs.writeFileSync(path.join(w.data, 'dashboard.html'), html('2.0.0', false));
    const unsynced = await cli(w, ['--no-sync', '--offline'], { deps });
    assert.ok(unsynced.out.includes(where), unsynced.out);
    assert.equal(read(w.data), html('2.0.0', false), '--no-sync: nothing written');

    assert.ok(!(await cli(w, ['--json', '--offline'], { deps })).out.includes('dashboard'));
    const unbuilt = await cli(w, ['--offline']);
    assert.ok(unbuilt.out.includes('\n' + en.pageNotBuilt + '\n'), unbuilt.out);
    assert.equal(read(w.data), html('3.1.0'), 'synced: written');
});

test('report: dashboard.html opened with the platform opener, no shell; --no-open or no opener prints the path', async () => {
    const data = path.join(tempDir(), 'Tom & Jerry data'); // `&` and spaces: an argument, never a shell's word
    fs.mkdirSync(data);
    const w = world({ claude: [transcripts()], data });
    const file = path.join(data, 'dashboard.html');
    const launched: string[][] = [];
    const launch: Launch = async (cmd, args) => (launched.push([cmd, ...args]), true);
    const deps = { pageFiles: () => page('3.1.0'), launch };
    const openers = { darwin: ['open', file], linux: ['xdg-open', file], win32: ['rundll32', 'url.dll,FileProtocolHandler', file] };
    for (const [platform, cmd] of Object.entries(openers)) {
        launched.length = 0;
        const r = await cli(w, ['report', '--offline'], { deps, io: { platform: platform as NodeJS.Platform } });
        assert.deepEqual(r, { code: 0, out: '', err: '' }, platform);
        assert.deepEqual(launched, [cmd], platform);
    }
    assert.equal(read(data), html('3.1.0'));
    assert.ok(fs.existsSync(path.join(data, 'machines')), 'synced');

    const printed = { code: 0, out: fill(en.dashboard, { file }), err: '' };
    launched.length = 0;
    assert.deepEqual(await cli(w, ['report', '--offline', '--no-open'], { deps }), printed);
    assert.deepEqual(launched, []);
    assert.deepEqual(await cli(w, ['report', '--offline'], { deps: { ...deps, launch: async () => false } }), printed, 'no opener');
});

test('report --no-sync: nothing scanned, but the page is written when due; without a built page: run yarn build', async () => {
    const w = world({ claude: [transcripts()] });
    const launch: Launch = async () => true;
    assert.deepEqual(await cli(w, ['report', '--no-sync', '--offline'], { deps: { pageFiles: () => page('3.1.0'), launch } }), { code: 0, out: '', err: '' });
    assert.deepEqual(posixPaths(snapshot(w.data)), [...ASSETS, 'dashboard.html'].sort());
    assert.deepEqual(await cli(w, ['report', '--offline'], { deps: { launch } }), { code: 1, out: '', err: en.pageNotBuilt });
});

// ---------- served from memory

// Timers that run only when the test fires them, or moves the clock past them
function fakeClock() {
    let now = 0;
    const timers: { ms: number; due: number; fn: () => void; on: boolean }[] = [];
    const after: After = (ms, fn) => {
        const timer = { ms, due: now + ms, fn, on: true };
        timers.push(timer);
        return () => void (timer.on = false);
    };
    const pending = () => timers.filter((t) => t.on).map((t) => t.ms);
    const run = (due: (t: (typeof timers)[number]) => boolean) => {
        for (const t of timers.filter((x) => x.on && due(x))) {
            t.on = false;
            t.fn();
        }
    };
    const fire = () => run(() => true);
    const advance = (ms: number) => {
        now += ms;
        run((t) => t.due <= now);
    };
    return { after, pending, fire, advance };
}

// `report` started, the address it opened, and its end; always ended by the caller (finally: s.clock.fire(); await s.done)
async function serving(w: World, argv: string[], deps: CliOptions['deps']) {
    let opened!: (url: string) => void;
    const url = new Promise<string>((resolve) => (opened = resolve));
    const clock = fakeClock();
    const launch: Launch = async (_, args) => (opened(args.at(-1)!), true);
    const done = cli(w, ['report', '--offline', ...argv], { deps: { pageFiles: () => page('3.1.0'), launch, listen: listenLocal, after: clock.after, ...deps } });
    const address = await Promise.race([url, done.then((r) => assert.fail(`ended before it opened: ${JSON.stringify(r)}`))]);
    let ended = false;
    void done.then(() => (ended = true));
    return {
        url: address, done, clock, get: (p: string) => fetch(new URL(p, address)),
        // whether it has stopped, once the server had a moment to close
        ended: async () => {
            for (let i = 0; i < 20 && !ended; i++) await new Promise((r) => setTimeout(r, 5));
            return ended;
        },
    };
}
type Serving = Awaited<ReturnType<typeof serving>>;

// Every .cc-cost file of a folder, as the page asks for it: each segment encoded, a cache-busting suffix
const dataFiles = (dir: string) => posixPaths(snapshot(dir)).filter((f) => f.endsWith('.cc-cost'));
const asked = (f: string) => f.split('/').map(encodeURIComponent).join('/') + '?t=1';

async function fetchAll(s: Serving, files: string[], from: string) {
    for (const f of files) {
        const res = await s.get(asked(f));
        assert.equal(res.status, 200, f);
        assert.equal(await res.text(), read(from, f), f);
        assert.equal(res.headers.get('content-type'), f.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', f);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff', f);
    }
}

// The server's side of ssh run by the local shell, in `home` as the remote home folder
const shell = (home: string): Runner => (args, input) => spawnRunner('sh')(['-c', `cd ${shQuote(home)} && ${args.at(-1)}`], input);
const POSIX = { skip: process.platform === 'win32' ? 'the server side needs a POSIX shell' : false };

test('report in SSH mode (Review Focus #4): the current page and the data served once from memory, nothing written here', POSIX, async () => {
    const server = tempDir();
    const runner = shell(server);
    const w = world({ claude: [transcripts()], config: { remote: 'pi@host:data', machine: "Uğur's Mac #1 %20" } });
    w.env.CC_COST_DIR = ''; // a data folder would take the server's place
    const deps = { runner };
    assert.deepEqual(await cli(w, ['sync', '--offline'], { deps: { ...deps, pageFiles: () => page('3.1.0') } }), { code: 0, out: '', err: '' });
    const root = path.join(server, 'data');
    assert.equal(read(root), html('3.1.0'));
    const summary = await cli(w, ['--no-sync', '--offline'], { deps: { ...deps, pageFiles: () => page('3.1.0') } });
    assert.ok(summary.out.includes('\n' + fill(en.dashboard, { file: 'pi@host:data/dashboard.html' }) + '\n'), summary.out);

    const home = snapshot(w.home);
    const tmp = tempDir();
    const realTmp = process.env.TMPDIR;
    process.env.TMPDIR = tmp; // os.tmpdir() of this run
    let s: Serving | undefined;
    try {
        s = await serving(w, [], { ...deps, pageFiles: () => page('3.2.0') });
        assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/\?serve=1$/);
        assert.equal(read(root), html('3.2.0'), 'the page written on the server before it was read');
        assert.deepEqual(s.clock.pending(), [30_000]);

        const prefix = s.url.replace(/\?serve=1$/, '');
        for (const wrong of ['/', '/dashboard.html', `/${'0'.repeat(32)}/dashboard.html`, prefix.slice(0, -1)]) assert.equal((await s.get(wrong)).status, 404, wrong);
        assert.deepEqual(s.clock.pending(), [30_000], 'a wrong path is not the page');
        for (const missing of ['nothing.cc-cost', '%E0%A4%A', 'machines/']) assert.equal((await s.get(missing)).status, 404, missing);
        assert.deepEqual(s.clock.pending(), [70_000], 'the page came: 70 s more after each request');

        for (const again of ['', 'dashboard.html']) {
            const res = await s.get(again);
            assert.deepEqual([res.status, res.headers.get('content-type'), await res.text()], [200, 'text/html; charset=utf-8', html('3.2.0')], again);
        }
        const files = dataFiles(root);
        assert.ok(files.some((f) => f.includes("Uğur's Mac #1 %20/")), files.join());
        await fetchAll(s, [...ASSETS, ...files], root);
        assert.equal(await s.ended(), false, 'every file sent, the page still open: it keeps serving');
        assert.equal((await s.get('bye')).status, 204);
        assert.deepEqual(s.clock.pending(), [2_000]);
        s.clock.advance(2_000);
        assert.deepEqual(await s.done, { code: 0, out: fill(en.served, { url: s.url }), err: '' }, 'the page closed: the end');
        assert.deepEqual(s.clock.pending(), []);
    } finally {
        if (realTmp === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = realTmp;
        s?.clock.fire();
        await s?.done;
    }
    assert.deepEqual(snapshot(w.home), home, 'nothing written in the home folder');
    assert.deepEqual(fs.readdirSync(tmp), [], 'nothing written in the temporary folder');
});

test('report --serve: the folder served the same way; old assets and other files are not waited for, and served as stored', async () => {
    const w = world({ claude: [transcripts()] });
    fs.mkdirSync(path.join(w.data, 'dashboard'), { recursive: true });
    fs.writeFileSync(path.join(w.data, 'dashboard', 'app-OLD.js'), 'old');
    fs.writeFileSync(path.join(w.data, 'notes.txt'), 'mine');
    fs.writeFileSync(path.join(w.data, 'x.constructor'), 'not a type'); // an extension named like an Object property
    const s = await serving(w, ['--serve'], {});
    try {
        const notes = await s.get('notes.txt');
        assert.deepEqual([notes.status, notes.headers.get('content-type'), await notes.text()], [200, 'application/octet-stream', 'mine']);
        const odd = await s.get('x.constructor');
        assert.deepEqual([odd.status, odd.headers.get('content-type')], [200, 'application/octet-stream']);
        assert.equal(await (await s.get('dashboard/app-OLD.js')).text(), 'old');
        assert.equal(await (await s.get('')).text(), html('3.1.0'));
        await fetchAll(s, [...ASSETS, ...dataFiles(w.data)], w.data);
        s.clock.fire();
        assert.equal((await s.done).code, 0);
    } finally {
        s.clock.fire();
        await s.done;
    }
});

test('report --serve keeps serving while the page says it is open: 30 s with no request, 70 s after the last, 2 s after a bye', async () => {
    const w = world({ claude: [transcripts()] });
    const unused = await serving(w, ['--serve'], {});
    unused.clock.advance(29_999);
    assert.equal(await unused.ended(), false);
    unused.clock.advance(1);
    assert.deepEqual(await unused.done, { code: 0, out: fill(en.served, { url: unused.url }), err: '' }, 'no browser within 30 s');

    // the page's heartbeat every 5 s keeps it up past 70 s; then silence ends it at 70 s
    const open = await serving(w, ['--serve', '--no-sync'], {});
    try {
        assert.equal((await open.get('')).status, 200);
        for (let i = 0; i < 30; i++) {
            open.clock.advance(5_000);
            const alive = await open.get('alive');
            assert.deepEqual([alive.status, await alive.text()], [204, '']);
        }
        assert.equal(await open.ended(), false, '150 s with the page open');
        open.clock.advance(69_999);
        assert.equal(await open.ended(), false);
        open.clock.advance(1);
        assert.equal((await open.done).code, 0, 'silent for 70 s');
    } finally {
        open.clock.fire();
    }
    await assert.rejects(open.get(''), 'the server is gone');

    // a bye: 2 s, unless a request follows (a reload asks for the page at once)
    const reload = await serving(w, ['--serve', '--no-sync'], {});
    try {
        assert.equal((await reload.get('bye')).status, 204);
        reload.clock.advance(1_999);
        assert.equal((await reload.get('')).status, 200);
        reload.clock.advance(2_000);
        assert.equal(await reload.ended(), false, 'reloaded: still serving');
        assert.equal((await reload.get('bye')).status, 204);
        reload.clock.advance(2_000);
        assert.equal((await reload.done).code, 0, 'closed: the end');
    } finally {
        reload.clock.fire();
    }

    // --no-open: the address printed, nothing launched
    const clock = fakeClock();
    const done = cli(w, ['report', '--serve', '--no-open', '--offline'], {
        deps: { pageFiles: () => page('3.1.0'), launch: async () => assert.fail('nothing opened'), listen: listenLocal, after: clock.after },
    });
    while (!clock.pending().length) await new Promise((r) => setTimeout(r, 5));
    clock.fire();
    const r = await done;
    const url = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/\?serve=1/.exec(r.out)?.[0] ?? '';
    assert.deepEqual(r, { code: 0, out: fill(en.served, { url }), err: '' });
});

test('report: an opener that throws closes the server at once, and the error goes on', async () => {
    const w = world({ claude: [transcripts()] });
    const clock = fakeClock();
    let port = 0;
    const run = cli(w, ['report', '--serve', '--offline'], {
        deps: {
            pageFiles: () => page('3.1.0'),
            launch: () => Promise.reject(new Error('boom')),
            listen: async (handler) => {
                const l = await listenLocal(handler);
                port = l.port;
                return l;
            },
            after: clock.after,
        },
    });
    await assert.rejects(run, /boom/);
    assert.deepEqual(clock.pending(), [], 'no timer left');
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'nothing listens');
});

test('report: a port that cannot be bound is a message and exit 1', async () => {
    const w = world({ claude: [transcripts()] });
    const reason = 'listen EACCES: permission denied 127.0.0.1';
    const r = await cli(w, ['report', '--serve', '--offline'], {
        deps: { pageFiles: () => page('3.1.0'), launch: async () => assert.fail('nothing opened'), listen: () => Promise.reject(new Error(reason)) },
    });
    assert.deepEqual(r, { code: 1, out: '', err: fill(en.serveFailed, { reason }) });
});

test('setup: the first sync writes the page, and the summary names it', async () => {
    const w = world({ claude: [transcripts()] });
    const r = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline'], { deps: { pageFiles: () => page('3.1.0') } });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.endsWith('\n\n' + fill(en.dashboard, { file: path.join(w.data, 'dashboard.html') })), r.out);
    assert.equal(read(w.data), html('3.1.0'));
    for (const a of ASSETS) assert.ok(fs.existsSync(path.join(w.data, a)), a);

    fs.writeFileSync(path.join(w.data, 'dashboard.html'), html('2.0.0', false));
    await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--no-sync', '--offline'], { deps: { pageFiles: () => page('3.1.0') } });
    assert.equal(read(w.data), html('2.0.0', false), '--no-sync: nothing written');
});

// ---------- report --keep

// A port free a moment ago
const freePort = async () => {
    const l = await listenLocal(() => {});
    await l.close();
    return l.port;
};

// `report --keep` run to its end (it leaves its server listening), with every server it started, to close at the end
async function keeping(w: World, argv: string[] = []) {
    const servers: { close(): Promise<void> }[] = [];
    const clock = fakeClock();
    const listen: Listen = async (handler, port) => {
        const l = await listenLocal(handler, port);
        servers.push(l);
        return l;
    };
    const r = await cli(w, ['report', '--keep', '--no-open', '--offline', ...argv], {
        deps: { pageFiles: () => page('3.1.0'), launch: async () => assert.fail('nothing opened'), listen, after: clock.after },
    });
    const url = /http:\/\/\S+/.exec(r.out)?.[0] ?? '';
    return { r, url, clock, get: (p: string) => fetch(new URL(p, url)), close: () => Promise.all(servers.map((s) => s.close())) };
}

// A request with a Host header of its own (fetch keeps its own)
const withHost = (url: string, host: string) => new Promise<number>((resolve, reject) => {
    const req = http.request(url, { headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
});

test('report --keep: a fixed address from the config, no timers, the store read again on each page load, until it is stopped', async () => {
    const port = await freePort();
    const w = world({ claude: [transcripts()], config: { reportPort: port } });
    const k = await keeping(w);
    try {
        assert.equal(k.r.code, 0, k.r.err);
        const token = loadConfig(w.file).config.reportToken!;
        assert.match(token, /^[0-9a-f]{32}$/);
        assert.equal(k.url, `http://127.0.0.1:${port}/${token}/`, 'no ?serve=1: the page sends no heartbeat');
        assert.equal(k.r.out, fill(en.servedKeep, { url: k.url }));
        if (process.platform !== 'win32') assert.equal(fs.statSync(w.file).mode & 0o777, 0o600);
        assert.deepEqual(k.clock.pending(), [], 'no timer');
        for (const p of ['alive', 'bye']) assert.equal((await k.get(p)).status, 204);
        assert.deepEqual(k.clock.pending(), []);

        // a data file as the page load read it, until the next page load
        const data = dataFiles(w.data).find((f) => f.startsWith('machines/') && f.includes('/2026-'))!;
        const was = read(w.data, data);
        assert.equal(await (await k.get('')).text(), html('3.1.0'));
        fs.writeFileSync(path.join(w.data, ...data.split('/')), 'synced since');
        assert.equal(await (await k.get(asked(data))).text(), was);
        assert.equal((await k.get('dashboard.html')).status, 200);
        assert.equal(await (await k.get(asked(data))).text(), 'synced since');
        fs.writeFileSync(path.join(w.data, ...data.split('/')), was);

        // a read that fails: 503 with its message, and the server goes on
        const away = w.data + '-away';
        fs.renameSync(w.data, away);
        fs.writeFileSync(w.data, 'a file where the folder was');
        const failed = await k.get('');
        assert.equal(failed.status, 503);
        assert.match(await failed.text(), /ENOTDIR/);
        assert.equal((await k.get(asked(data))).status, 503, 'read again, failing again');
        fs.rmSync(w.data);
        fs.renameSync(away, w.data);
        assert.equal((await k.get(asked(data))).status, 200, 'read again');

        // another host's name (a DNS rebinding page) is refused; localhost is this computer
        assert.equal(await withHost(k.url, `evil.example:${port}`), 403);
        assert.equal(await withHost(k.url, `localhost:${port}`), 200);
        assert.equal(await withHost(k.url, `127.0.0.1:${port + 1}`), 403);
        // none at all (HTTP/1.0)
        const raw = await new Promise<string>((resolve, reject) => {
            const socket = net.connect(port, '127.0.0.1', () => socket.end(`GET ${new URL(k.url).pathname} HTTP/1.0\r\n\r\n`));
            let got = '';
            socket.on('data', (d) => (got += d)).on('end', () => resolve(got)).on('error', reject);
        });
        assert.match(raw, /^HTTP\/1\.1 403 /);
        // the token is shown once, in the address report --keep starts with; never by config, status or doctor
        assert.ok(k.url.includes(token));
        for (const args of [['config'], ['config', '--json'], ['status'], ['status', '--json'], ['doctor'], ['doctor', '--json']]) {
            const r = await cli(w, [...args, '--offline'], { deps: { exec: () => ({ status: 0, stdout: '', stderr: '' }) } });
            assert.ok(!(r.out + r.err).includes(token), args.join(' '));
        }
    } finally {
        await k.close();
    }

    // the same address on the next run; a new one once the token is removed
    const again = await keeping(w);
    await again.close();
    assert.equal(again.url, k.url);
    assert.deepEqual(await cli(w, ['config', 'set', 'reportToken', '']), { code: 0, out: en.reportTokenReset, err: '' });
    assert.equal(loadConfig(w.file).config.reportToken, undefined);
    assert.equal(loadConfig(w.file).config.reportPort, port, 'the rest kept');
    const fresh = await keeping(w);
    await fresh.close();
    assert.notEqual(fresh.url, k.url);
    assert.equal(fresh.url, `http://127.0.0.1:${port}/${loadConfig(w.file).config.reportToken}/`);
});

test('report --keep: a port in use is said with how to choose another, exit 1; without a port in the config, 47210', async () => {
    const taken = await listenLocal(() => {});
    try {
        const w = world({ claude: [transcripts()], config: { reportPort: taken.port } });
        const k = await keeping(w);
        await k.close();
        assert.deepEqual(k.r, { code: 1, out: '', err: fill(en.portInUse, { port: taken.port }) });
    } finally {
        await taken.close();
    }
    // a port or a token typed into the file by hand
    for (const reportPort of [0, 70000, 80.5, '8080'] as unknown as number[]) {
        const bad = world({ claude: [transcripts()], config: { reportPort } });
        assert.deepEqual(await cli(bad, ['report', '--keep', '--offline'], { deps: { pageFiles: () => page('3.1.0') } }),
            { code: 1, out: '', err: fill(en.configCheck.reportPort, { value: String(reportPort) }) });
        assert.deepEqual(fs.readdirSync(bad.data), [], 'refused before any sync or page write');
    }
    const short = world({ claude: [transcripts()], config: { reportPort: await freePort(), reportToken: 'abc' } });
    const k = await keeping(short);
    await k.close();
    assert.match(loadConfig(short.file).config.reportToken!, /^[0-9a-f]{32}$/, 'a short one made anew');
    assert.ok(k.url.endsWith(`/${loadConfig(short.file).config.reportToken}/`));

    let asked: number | undefined;
    const w = world({ claude: [transcripts()] });
    const r = await cli(w, ['report', '--keep', '--offline'], {
        deps: { pageFiles: () => page('3.1.0'), launch: async () => assert.fail('nothing opened'), listen: async (_, port) => ((asked = port), Promise.reject(new Error('no'))) },
    });
    assert.deepEqual([r.code, asked], [1, 47210]);
    assert.equal(r.err, fill(en.serveFailed, { reason: 'no' }));
});
