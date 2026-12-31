import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createContext, type Io } from '../../src/cli/context.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { heal } from '../../src/setup/heal.ts';
import { hookCommand, hookRunner, installHook } from '../../src/setup/hook.ts';
import { installSchedule, scheduledRunner, type Runner } from '../../src/setup/schedule.ts';
import { tempDir } from '../tmp.ts';
import { fakeSystem } from './fake-system.ts';

const file = (...parts: string[]) => {
    const p = path.join(...parts);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
    return p;
};
// The hook stores paths with forward slashes
const asHook = (r: Runner) => ({ node: r.node.replace(/\\/g, '/'), script: r.script.replace(/\\/g, '/') });

// A fake home with one Claude folder, a fake scheduler, and three copies of cc-cost: this one (an npm install),
// a working one elsewhere, and one whose node was removed (a Node upgrade under nvm)
function world(platform: NodeJS.Platform, opts: { interactive?: boolean; fail?: string[]; claudeDirs?: number; argv?: string[] } = {}) {
    const home = tempDir('cc-cost-home-');
    const claude = Array.from({ length: opts.claudeDirs ?? 1 }, (_, i) => path.join(home, `claude-${i}`));
    for (const dir of claude) fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    const env = {
        HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), APPDATA: path.join(home, 'AppData'),
        CLAUDE_CONFIG_DIR: claude.join(','), CC_COST_TASK: 'cc-cost-test',
    };
    const lib = (dir: string) => file(home, dir, 'lib', 'node_modules', '@ugurcandede', 'cc-cost', 'dist', 'cli.js');
    const current: Runner = { node: file(home, 'node-24', 'bin', 'node'), script: lib('node-24') };
    const foreign: Runner = { node: file(home, 'other', 'bin', 'node'), script: lib('other') };
    const broken: Runner = { node: path.join(home, 'node-22', 'bin', 'node'), script: lib('node-22') };
    const { sys } = fakeSystem(platform, { home, env, fail: opts.fail });
    const out: string[] = [], err: string[] = [];
    const io: Io = {
        out: (s) => out.push(s), err: (s) => err.push(s), env, platform, now: () => new Date('2026-12-19T12:00:00Z'),
        interactive: opts.interactive ?? true, color: false, input: {} as Io['input'], output: {} as Io['output'],
    };
    const ctx = createContext(opts.argv ?? [], io);
    const settings = claude.map((d) => path.join(d, 'settings.json'));
    const run = (runner = current) => heal(ctx, { runner, exec: sys.exec, uid: sys.uid });
    return { sys, ctx, out, err, current, foreign, broken, settings, run };
}

for (const platform of ['darwin', 'linux', 'win32'] as const) {
    test(`${platform}: in a terminal, from an installed package, a schedule and hook whose node is gone point at this copy again`, () => {
        const w = world(platform);
        installSchedule(w.sys, w.broken, en);
        installHook(w.broken, w.settings[0]!);
        const lines = w.run();
        const what = installSchedule(w.sys, w.current, en).what; // the same location again
        assert.deepEqual(lines, [
            fill(en.heal.schedule, { path: w.broken.node, what }),
            fill(en.heal.hook, { path: asHook(w.broken).node, file: w.settings[0]! }),
        ]);
        assert.deepEqual(w.err, lines, 'printed on stderr');
        assert.deepEqual(w.out, []);
        assert.deepEqual(scheduledRunner(w.sys), w.current);
        assert.deepEqual(hookRunner(w.settings[0]!), asHook(w.current));
        assert.deepEqual(w.run(), [], 'healed: nothing to do the next time');
    });
}

test('a script that is gone counts too', () => {
    const w = world('linux');
    const moved = { ...w.foreign, script: path.join(path.dirname(w.foreign.script), 'gone.js') };
    installSchedule(w.sys, moved, en);
    assert.equal(w.run().length, 1);
    assert.ok(w.err[0]!.includes(`pointed at ${moved.script},`));
});

test('the schedule and the hook (--quiet, --from-hook) heal nothing, though a hidden console looks like a terminal', () => {
    for (const argv of [['sync', '--quiet'], ['sync', '--from-hook'], ['sync', '--quiet', '--from-hook']]) {
        const w = world('win32', { argv });
        installSchedule(w.sys, w.broken, en);
        installHook(w.broken, w.settings[0]!);
        const before = fs.readFileSync(w.settings[0]!, 'utf8');
        assert.deepEqual(w.run(), [], argv.join(' '));
        assert.deepEqual([w.err, w.out], [[], []]);
        assert.deepEqual(scheduledRunner(w.sys), w.broken);
        assert.equal(fs.readFileSync(w.settings[0]!, 'utf8'), before);
    }
});

test('a Claude settings.json of an odd shape is left alone and stops nothing', () => {
    const w = world('linux');
    fs.writeFileSync(w.settings[0]!, JSON.stringify({ hooks: { SessionEnd: 'x' } }));
    installSchedule(w.sys, w.broken, en);
    assert.equal(w.run().length, 1, 'the schedule is still healed');
    assert.equal(fs.readFileSync(w.settings[0]!, 'utf8'), JSON.stringify({ hooks: { SessionEnd: 'x' } }));
});

test('not in a terminal: nothing is checked or changed', () => {
    const w = world('linux', { interactive: false });
    installSchedule(w.sys, w.broken, en);
    installHook(w.broken, w.settings[0]!);
    assert.deepEqual(w.run(), []);
    assert.deepEqual(scheduledRunner(w.sys), w.broken);
    assert.deepEqual(hookRunner(w.settings[0]!), asHook(w.broken));
});

test('not an installed package (a checkout, npx, dlx): nothing is changed', () => {
    const w = world('darwin');
    installSchedule(w.sys, w.broken, en);
    installHook(w.broken, w.settings[0]!);
    const checkout = { ...w.current, script: file(tempDir('cc-cost-src-'), 'cc-cost', 'src', 'cli', 'bin.ts') };
    const npx = { ...w.current, script: file(tempDir('cc-cost-npx-'), '_npx', '1a2b', 'node_modules', '@ugurcandede', 'cc-cost', 'dist', 'cli.js') };
    assert.deepEqual(w.run(checkout), []);
    assert.deepEqual(w.run(npx), []);
    assert.deepEqual(scheduledRunner(w.sys), w.broken);
    assert.deepEqual(hookRunner(w.settings[0]!), asHook(w.broken));
});

test('a working schedule and hook of another installation are never taken over', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
        const w = world(platform);
        installSchedule(w.sys, w.foreign, en);
        installHook(w.foreign, w.settings[0]!);
        const before = fs.readFileSync(w.settings[0]!, 'utf8');
        assert.deepEqual(w.run(), [], platform);
        assert.deepEqual(scheduledRunner(w.sys), w.foreign);
        assert.equal(fs.readFileSync(w.settings[0]!, 'utf8'), before);
    }
});

test('this installation\'s own hook, written before --from-hook, gets the flag without a word; another\'s does not', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
        const w = world(platform, { claudeDirs: 2 });
        const before = (r: Runner) => hookCommand(r).replace(/ --from-hook$/, '');
        for (const [i, r] of [w.current, w.foreign].entries())
            fs.writeFileSync(w.settings[i]!, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: before(r), timeout: 60 }] }] } }));
        assert.deepEqual(w.run(), [], platform);
        const command = (i: number) => JSON.parse(fs.readFileSync(w.settings[i]!, 'utf8')).hooks.SessionEnd[0].hooks[0].command;
        // on Windows with no Git Bash (none in this environment) in PowerShell's form
        assert.equal(command(0), hookCommand(w.current, platform === 'win32' ? 'powershell' : 'bash'), platform);
        assert.equal(command(1), before(w.foreign), platform);
        assert.deepEqual(w.err, []);
    }
});

test('no schedule and no hook: none is added', () => {
    const w = world('win32');
    assert.deepEqual(w.run(), []);
    assert.equal(scheduledRunner(w.sys), undefined);
    assert.equal(fs.existsSync(w.settings[0]!), false);
});

test('only the broken one is reinstalled: the hook in one account, the schedule left alone', () => {
    const w = world('linux', { claudeDirs: 3 });
    installSchedule(w.sys, w.foreign, en);
    installHook(w.broken, w.settings[0]!);
    installHook(w.foreign, w.settings[1]!);
    // settings[2]: no hook at all
    assert.deepEqual(w.run(), [fill(en.heal.hook, { path: asHook(w.broken).node, file: w.settings[0]! })]);
    assert.deepEqual(scheduledRunner(w.sys), w.foreign);
    assert.equal(JSON.parse(fs.readFileSync(w.settings[0]!, 'utf8')).hooks.SessionEnd[0].hooks[0].command, hookCommand(w.current));
    assert.deepEqual(hookRunner(w.settings[1]!), asHook(w.foreign));
    assert.equal(fs.existsSync(w.settings[2]!), false);
});

test('a reinstall that fails says why', () => {
    const w = world('darwin', { fail: ['bootstrap'] });
    fs.mkdirSync(path.join(w.sys.home, 'Library', 'LaunchAgents'), { recursive: true });
    // installed while launchctl still worked
    fs.writeFileSync(path.join(w.sys.home, 'Library', 'LaunchAgents', 'com.cc-cost-test.sync.plist'), fakePlist(w.broken));
    assert.deepEqual(w.run(), [fill(en.setup.scheduleFailed, { reason: 'bootstrap failed' })]);
});

const fakePlist = (r: Runner) => `<plist><dict><key>ProgramArguments</key><array><string>${r.node}</string><string>${r.script}</string></array></dict></plist>`;
