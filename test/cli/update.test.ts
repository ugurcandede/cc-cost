import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { update } from '../../src/cli/commands/update.ts';
import { createContext, type Io } from '../../src/cli/context.ts';
import { fetchRegistry, installMethod, isNewer, latestVersion, updateCache, updateCommand } from '../../src/cli/update.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import type { Exec } from '../../src/setup/schedule.ts';
import { tempDir } from '../tmp.ts';

const NOW = new Date('2026-12-19T12:00:00Z');
const NAME = '@ugurcandede/cc-cost';
const URL = 'https://registry.npmjs.org/@ugurcandede%2fcc-cost/latest';
const registry = (version: unknown) => {
    const asked: string[] = [];
    const fetch = async (url: string) => {
        asked.push(url);
        return JSON.stringify({ version });
    };
    return { fetch, asked };
};
const down = async (): Promise<string> => {
    throw new Error('HTTP 503');
};

test('version comparison', () => {
    assert.ok(isNewer('0.1.1', '0.1.0'));
    assert.ok(isNewer('0.2.0', '0.1.9'));
    assert.ok(isNewer('1.0.0', '0.9.9'));
    assert.ok(isNewer('0.10.0', '0.9.0'), 'numeric, not string, comparison');
    assert.ok(!isNewer('0.1.0', '0.1.0'));
    assert.ok(!isNewer('0.1.0', '0.1.1'));
    assert.ok(!isNewer('0.2.0-beta.1', '0.2.0'), 'a pre-release is not newer than its release');
    assert.ok(isNewer('0.2.0', '0.2.0-beta.1'));
    assert.ok(isNewer('1.0.1', '1.0'), 'a missing part counts as 0');
    assert.ok(!isNewer('1.0', '1.0.1'));
    assert.ok(isNewer('1.x.1', '1.0.0'), 'a part that is not a number counts as 0');
});

test('install method from the script path', () => {
    const pkg = ['node_modules', '@ugurcandede', 'cc-cost', 'dist', 'cli.js'];
    const win = (...parts: string[]) => [...parts, ...pkg].join('\\');
    assert.equal(installMethod(win('C:', 'Users', 'me', 'AppData', 'Local', 'nvm', 'v25.2.1')), 'npm');
    assert.equal(installMethod(win('C:', 'Users', 'me', 'AppData', 'Roaming', 'npm')), 'npm');
    assert.equal(installMethod('/usr/local/lib/' + pkg.join('/')), 'npm');
    assert.equal(installMethod('/Users/me/.config/yarn/global/' + pkg.join('/')), 'yarn');
    assert.equal(installMethod(win('C:', 'Users', 'me', 'AppData', 'Local', 'Yarn', 'Data', 'global')), 'yarn');
    assert.equal(installMethod('/Users/me/Library/pnpm/global/5/' + pkg.join('/')), 'pnpm');
    assert.equal(installMethod('/home/me/src/cc-cost/dist/cli.js'), 'unknown', 'a git checkout');
    // npx, yarn dlx and pnpm dlx: temporary folders
    assert.equal(installMethod(win('C:', 'Users', 'me', 'AppData', 'Local', 'npm-cache', '_npx', '1a2b')), 'ephemeral');
    assert.equal(installMethod('/tmp/xfs-1a2b/dlx-4242/' + pkg.join('/')), 'ephemeral');
    assert.equal(installMethod('/home/me/.cache/pnpm/dlx/abc123/' + pkg.join('/')), 'ephemeral');
});

test('update commands per package manager', () => {
    assert.deepEqual(updateCommand.npm(NAME), ['npm', 'i', '-g', `${NAME}@latest`, '--prefer-online']);
    assert.deepEqual(updateCommand.yarn(NAME), ['yarn', 'global', 'add', `${NAME}@latest`]);
    assert.deepEqual(updateCommand.pnpm(NAME), ['pnpm', 'add', '-g', `${NAME}@latest`]);
});

test('latest version: a fresh cache answers without asking the registry; offline never asks', async () => {
    const cache = updateCache(tempDir('cc-cost-update-'));
    const r = registry('9.9.9');
    fs.writeFileSync(cache, JSON.stringify({ checked: '2026-12-19T00:00:00Z', latest: '9.9.9' }));
    assert.equal(await latestVersion(NAME, cache, { fetch: r.fetch, now: NOW }), '9.9.9');
    fs.writeFileSync(cache, JSON.stringify({ checked: '2000-01-01T00:00:00Z', latest: '1.2.3' }));
    assert.equal(await latestVersion(NAME, cache, { fetch: r.fetch, now: NOW, offline: true }), '1.2.3');
    assert.deepEqual(r.asked, []);
});

test('fetchRegistry: the body of a 200, an error naming the status otherwise, a timeout for no answer', async (t) => {
    const server = http.createServer((req, res) => {
        if (req.url === '/slow') return; // never answers
        res.statusCode = req.url === '/ok' ? 200 : 404;
        res.end(req.url === '/ok' ? '{"version":"3.0.0"}' : 'not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
    }));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal(await fetchRegistry(`${base}/ok`), '{"version":"3.0.0"}');
    await assert.rejects(fetchRegistry(`${base}/missing`), { message: 'HTTP 404' });
    await assert.rejects(fetchRegistry(`${base}/slow`, 50), { name: 'TimeoutError' });
});

test('latest version: without a fetch of its own, the registry is the default; offline it is never asked', async () => {
    const cache = updateCache(tempDir('cc-cost-update-'));
    fs.writeFileSync(cache, JSON.stringify({ checked: '2000-01-01T00:00:00Z', latest: '1.2.3' }));
    assert.equal(await latestVersion(NAME, cache, { now: NOW, offline: true }), '1.2.3');
});

test('latest version: a stale or missing cache asks the registry and records the answer', async () => {
    const dir = tempDir('cc-cost-update-');
    const cache = updateCache(path.join(dir, 'config'));
    const r = registry('3.1.0');
    assert.equal(await latestVersion(NAME, cache, { fetch: r.fetch, now: NOW }), '3.1.0');
    assert.deepEqual(r.asked, [URL]);
    assert.deepEqual(JSON.parse(fs.readFileSync(cache, 'utf8')), { checked: NOW.toISOString(), latest: '3.1.0' });
    // a day later
    const later = new Date(NOW.getTime() + 24 * 3600 * 1000);
    assert.equal(await latestVersion(NAME, cache, { fetch: registry('3.2.0').fetch, now: later }), '3.2.0');
    // forced: asks even with a fresh cache
    assert.equal(await latestVersion(NAME, cache, { fetch: registry('3.3.0').fetch, now: later, force: true }), '3.3.0');
});

test('latest version: the registry down or without a version gives what is cached; forced, it throws', async () => {
    const cache = updateCache(tempDir('cc-cost-update-'));
    assert.equal(await latestVersion(NAME, cache, { fetch: down, now: NOW }), undefined, 'nothing cached');
    fs.writeFileSync(cache, JSON.stringify({ checked: '2000-01-01T00:00:00Z', latest: '1.2.3' }));
    assert.equal(await latestVersion(NAME, cache, { fetch: down, now: NOW }), '1.2.3');
    assert.equal(await latestVersion(NAME, cache, { fetch: registry(undefined).fetch, now: NOW }), '1.2.3', 'no version in the answer');
    assert.equal(await latestVersion(NAME, cache, { fetch: async () => 'not json', now: NOW }), '1.2.3');
    await assert.rejects(latestVersion(NAME, cache, { fetch: down, now: NOW, force: true }), { message: 'registry unreachable' });
});

// The update command, run on a fake io in a home of its own
function setup(platform: NodeJS.Platform = 'linux', argv: string[] = [], extraEnv: Record<string, string> = {}) {
    const home = tempDir('cc-cost-home-');
    const out: string[] = [], err: string[] = [];
    const io: Io = {
        out: (s) => out.push(s), err: (s) => err.push(s), env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), APPDATA: path.join(home, 'AppData'), ...extraEnv },
        platform, now: () => NOW, interactive: false, color: false, input: {} as Io['input'], output: {} as Io['output'],
    };
    const ctx = createContext(['update', ...argv], io);
    const calls: string[][] = [];
    const inherited: (boolean | undefined)[] = [];
    // with inherit, a real exec leaves the output on the terminal and returns none
    const exec = (status: number | null): Exec => (cmd, args, _input, opts) => {
        calls.push([cmd, ...args]);
        inherited.push(opts?.inherit);
        return { status, stdout: '', stderr: '' };
    };
    return { ctx, out, err, calls, inherited, exec };
}
const installed = (manager: string) =>
    ({ npm: '/usr/local/lib', yarn: '/home/me/.config/yarn/global', pnpm: '/home/me/.local/share/pnpm/global/5' })[manager] + '/node_modules/@ugurcandede/cc-cost/dist/cli.js';

for (const manager of ['npm', 'yarn', 'pnpm'] as const) {
    test(`update: installed with ${manager}, a newer version → its package manager updates it`, async () => {
        const s = setup();
        const command = updateCommand[manager](s.ctx.pkg.name);
        assert.equal(await update(s.ctx, { script: installed(manager), exec: s.exec(0), fetch: registry('99.0.0').fetch }), 0);
        assert.deepEqual(s.calls, [command]);
        assert.deepEqual(s.inherited, [true], 'its progress shows on the terminal as it happens');
        assert.deepEqual(s.out, [fill(en.update.running, { latest: '99.0.0', command: command.join(' ') }), fill(en.update.done, { latest: '99.0.0' })]);
        assert.deepEqual(s.err, []);
    });
}

test('update: on Windows the package manager runs through cmd.exe, which starts .cmd files', async () => {
    const s = setup('win32');
    await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: registry('99.0.0').fetch });
    assert.deepEqual(s.calls, [['cmd.exe', '/d', '/s', '/c', updateCommand.npm(s.ctx.pkg.name).join(' ')]]);
    assert.deepEqual(s.inherited, [true]);
    // the shell Windows names in ComSpec, as 2.0's shell: true used
    const comspec = setup('win32', [], { ComSpec: 'C:\\Windows\\system32\\cmd.exe' });
    await update(comspec.ctx, { script: installed('npm'), exec: comspec.exec(0), fetch: registry('99.0.0').fetch });
    assert.deepEqual(comspec.calls[0]!.slice(0, 2), ['C:\\Windows\\system32\\cmd.exe', '/d']);
});

test('update: the package manager fails → the command to run, exit 1 (its own error is already on the terminal)', async () => {
    const s = setup();
    const command = updateCommand.npm(s.ctx.pkg.name).join(' ');
    assert.equal(await update(s.ctx, { script: installed('npm'), exec: s.exec(243), fetch: registry('99.0.0').fetch }), 1);
    assert.deepEqual(s.err, [fill(en.update.failed, { code: '243', command })]);
    const unstarted = setup();
    assert.equal(await update(unstarted.ctx, { script: installed('npm'), exec: unstarted.exec(null), fetch: registry('99.0.0').fetch }), 1);
    assert.deepEqual(unstarted.err, [fill(en.update.failed, { code: 'null', command })]);
});

test('update: already the newest → says so and runs nothing', async () => {
    const s = setup();
    assert.equal(await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: registry(s.ctx.pkg.version).fetch }), 0);
    assert.deepEqual(s.out, [fill(en.update.upToDate, { current: s.ctx.pkg.version })]);
    assert.deepEqual(s.calls, []);
});

test('update: registry unreachable → says so, exit 1', async () => {
    const s = setup();
    assert.equal(await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: down }), 1);
    assert.deepEqual(s.err, [en.update.checkFailed]);
    assert.deepEqual(s.calls, []);
});

test('update: through npx or dlx, or from a checkout → how to update instead; nothing asked or run', async () => {
    const s = setup();
    const r = registry('99.0.0');
    const npx = '/home/me/.npm/_npx/1a2b/node_modules/@ugurcandede/cc-cost/dist/cli.js';
    assert.equal(await update(s.ctx, { script: npx, exec: s.exec(0), fetch: r.fetch }), 0);
    assert.equal(await update(s.ctx, { script: '/home/me/src/cc-cost/src/cli/bin.ts', exec: s.exec(0), fetch: r.fetch }), 0);
    assert.deepEqual(s.out, [fill(en.update.ephemeral, { pkg: s.ctx.pkg.name }), fill(en.update.manual, { path: '/home/me/src/cc-cost/src/cli/bin.ts' })]);
    assert.deepEqual(r.asked, []);
    assert.deepEqual(s.calls, []);
});

test('update --quiet: prints nothing on success, errors still', async () => {
    const s = setup('linux', ['--quiet']);
    assert.equal(await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: registry('99.0.0').fetch }), 0);
    assert.deepEqual(s.out, []);
    assert.equal(await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: down }), 1);
    assert.deepEqual(s.err, [en.update.checkFailed]);
});

test('update: the registry answer is cached in the config folder', async () => {
    const s = setup();
    await update(s.ctx, { script: installed('npm'), exec: s.exec(0), fetch: registry('99.0.0').fetch });
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.ctx.paths.configDir, 'update-check.json'), 'utf8')).latest, '99.0.0');
});
