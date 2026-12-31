import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Window } from 'happy-dom';
import { configFile } from '../src/cli/config.ts';

// test/isolate.mjs, preloaded by every test script, keeps the real home, config and data out of reach; and bin.ts,
// the process entry, runs nothing when imported.

const root = process.env.CC_COST_TEST_ROOT;
const inside = (p: string | undefined) => !!root && !!p && !path.relative(root, p).startsWith('..') && !path.isAbsolute(path.relative(root, p));

test('a test process has a home, config folder, Claude folder and data folder in its own temp folder', () => {
    assert.ok(root && fs.existsSync(root), 'test/isolate.mjs is preloaded');
    assert.ok(inside(os.homedir()), os.homedir());
    assert.ok(inside(configFile(process.env, process.platform)));
    assert.ok(inside(process.env.CC_COST_DIR));
    assert.ok(inside(process.env.CLAUDE_CONFIG_DIR));
    assert.equal(process.env.CC_COST_TASK, 'cc-cost-test');
    for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) assert.equal(process.env[k], '', k);
});

test('importing bin.ts runs nothing; spawned, it runs', async () => {
    const said: unknown[] = [];
    const { log, error } = console;
    console.log = console.error = (...a: unknown[]) => said.push(a);
    try {
        await import('../src/cli/bin.ts');
    } finally {
        Object.assign(console, { log, error });
    }
    assert.deepEqual(said, []);
    assert.equal(process.exitCode, undefined);
    assert.equal(fs.existsSync(path.dirname(configFile(process.env, process.platform))), false, 'no config folder made');

    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'cli', 'bin.ts'), '--version'], { encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [0, pkg.version + '\n']);
});

test('importing bin.ts from a process started without a script runs nothing either', () => {
    const bin = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'cli', 'bin.ts')).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(bin)})`], { encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
});

test('fetch, http and https reach only this computer, redirects included', async () => {
    for (const url of ['https://registry.npmjs.org/@ugurcandede%2fcc-cost/latest', 'https://platform.claude.com/docs/en/about-claude/pricing.md'])
        await assert.rejects(fetch(url), { message: `network disabled in tests: ${url}` });
    await assert.rejects(fetch(new Request('http://example.com/')), /network disabled in tests/);
    assert.throws(() => http.get('http://example.com/'), /network disabled in tests: example.com/);
    assert.throws(() => https.request({ hostname: 'registry.npmjs.org' }), /network disabled in tests/);
    assert.throws(() => http.request('http://127.0.0.1/', { hostname: 'example.com' }), /network disabled in tests/);

    const out = 'https://registry.npmjs.org/';
    const server = http.createServer((req, res) => {
        if (req.url === '/out') res.writeHead(302, { location: out }).end();
        else if (req.url === '/in') res.writeHead(302, { location: '/' }).end();
        else res.end('here');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const { port } = server.address() as AddressInfo;
        const local = `http://127.0.0.1:${port}`;
        for (const host of ['127.0.0.1', 'localhost']) assert.equal(await (await fetch(`http://${host}:${port}/`)).text(), 'here');
        const kept = await fetch(`${local}/out`);
        assert.deepEqual([kept.status, kept.headers.get('location')], [302, out], 'a redirect is not followed by default');
        await assert.rejects(fetch(`${local}/out`, { redirect: 'follow' }), { message: `network disabled in tests: ${out}` });
        assert.equal(await (await fetch(`${local}/in`, { redirect: 'follow' })).text(), 'here', 'a local redirect, asked for, is followed');
        await assert.rejects(fetch(`${local}/in`, { redirect: 'error' }));
        const body = await new Promise<string>((resolve) => http.get(`${local}/`, (res) => res.setEncoding('utf8').on('data', resolve)));
        assert.equal(body, 'here');
    } finally {
        server.close();
    }
});

test('a child started with an env of its own still gets the isolated home, unless it sets one', async () => {
    const home = process.env.HOME!;
    const homeOf = (r: { stdout: string | Buffer }) => String(r.stdout).trim();
    const args = ['-p', 'require("os").homedir()'];
    const only = { PATH: process.env.PATH };
    assert.equal(homeOf(spawnSync(process.execPath, args, { env: { PATH: process.env.PATH } })), home, 'literal');
    const opts = { env: only, encoding: 'utf8' as const };
    assert.equal(homeOf(spawnSync(process.execPath, args, opts)), home, 'options in a variable');
    assert.equal(homeOf(spawnSync(process.execPath, args, { 'env': only })), home, 'a quoted key');
    assert.equal(homeOf({ stdout: execFileSync(process.execPath, args, { env: only }) }), home, 'execFileSync');
    assert.equal(homeOf(await promisify(execFile)(process.execPath, args, { env: only })), home, 'execFile, promisified');
    const own = path.join(home, 'own');
    assert.equal(homeOf(spawnSync(process.execPath, args, { env: { ...only, HOME: undefined, USERPROFILE: undefined } })), home, 'undefined unsets nothing');
    assert.equal(homeOf(spawnSync(process.execPath, args, { env: { ...only, HOME: own, USERPROFILE: own } })), own, 'its own home is kept');
    const r = spawnSync(process.execPath, ['-p', 'process.env.CC_COST_DIR + "|" + process.env.CC_COST_TASK'], { env: only, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), `${process.env.CC_COST_DIR}|cc-cost-test`);
});

test('the temp folder goes on SIGTERM and SIGINT too, with the usual exit code', { skip: process.platform === 'win32' && 'no POSIX signals' }, async () => {
    const preload = pathToFileURL(path.join(import.meta.dirname, 'isolate.mjs')).href;
    for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]] as const) {
        const child = spawn(process.execPath, ['--import', preload, '-e', 'console.log(process.env.CC_COST_TEST_ROOT); setInterval(() => {}, 1000)']);
        const dir = await new Promise<string>((resolve) => child.stdout.once('data', (d: Buffer) => resolve(d.toString().trim())));
        assert.ok(fs.existsSync(dir));
        const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
        child.kill(signal);
        assert.equal(await exited, code, signal);
        assert.equal(fs.existsSync(dir), false, signal);
    }
});

test('a failed equality on a page element fails at once with one short line, instead of walking the page (once 245 GB)', async () => {
    const win = new Window();
    win.document.body.innerHTML = '<div><p>x</p></div>';
    const p = win.document.querySelector('p');
    try {
        const failed = (f: () => void, message: string) => assert.throws(f, (e: Error) => e.message === message);
        failed(() => assert.equal(p, null), 'equal failed: [HTMLParagraphElement] is not null');
        failed(() => assert.strictEqual(null, p), 'strictEqual failed: null is not [HTMLParagraphElement]');
        failed(() => assert.notEqual(p, p), 'notEqual failed: [HTMLParagraphElement] is [HTMLParagraphElement]');
        failed(() => assert.deepEqual([p], []), 'deepEqual failed: [ [HTMLParagraphElement] ] is not []');
        failed(() => assert.notDeepStrictEqual({ p }, { p }), 'notDeepStrictEqual failed: { p: [HTMLParagraphElement] } is { p: [HTMLParagraphElement] }');
        failed(() => assert.equal(p, null, 'own message'), 'own message');
        assert.throws(() => assert.equal(p, null, new RangeError('own error')), RangeError);
        try {
            assert.equal(p, null);
        } catch (e) {
            // the reporter prints these too
            assert.deepEqual([(e as assert.AssertionError).actual, (e as assert.AssertionError).expected], ['[HTMLParagraphElement]', 'null']);
        }
        // what holds still passes, and plain data keeps node's own diff
        assert.equal(p, p);
        assert.deepEqual([p], [p]);
        assert.notEqual(p, null);
        assert.notDeepEqual([p], []);
        assert.throws(() => assert.deepEqual({ a: [1] }, { a: [2] }), (e: Error) => e.message.includes('+   ') && e.message.includes('-   '));
    } finally {
        await win.happyDOM.close();
    }
});
