import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import {
    installSchedule, plistFor, PROBE_TIMEOUT, removeSchedule, scheduledRunner, scheduleInstalled, systemdUnits, taskName, windowsQueryScript, windowsTaskScript,
    type Exec, type Runner, type System,
} from '../../src/setup/schedule.ts';
import { tempDir } from '../tmp.ts';
import { fakeSystem } from './fake-system.ts';

const PLATFORMS = ['darwin', 'linux', 'win32'] as const;
// Characters each scheduler has to escape: a space, a single quote, & and <>
const runner: Runner = { node: 'C:\\Program Files\\node & co\\node.exe', script: "C:\\Users\\o'brien\\<cc-cost>\\cli.js" };

test('the task name: CC_COST_TASK, else cc-cost', () => {
    assert.equal(taskName({ CC_COST_TASK: 'cc-cost-test' }), 'cc-cost-test');
    assert.equal(taskName({ CC_COST_TASK: '' }), 'cc-cost');
    assert.equal(taskName({}), 'cc-cost');
});

test('scheduler definitions carry the runner and escape it', () => {
    // the path sits in a single-quoted literal nested inside another, so its quote is doubled twice
    assert.ok(windowsTaskScript(runner, 'cc-cost').includes(`''C:\\Users\\o''''brien\\<cc-cost>\\cli.js''`));
    assert.match(windowsTaskScript(runner, "it's"), /-TaskName 'it''s'/);
    assert.match(windowsQueryScript("it's"), /-TaskName 'it''s' -ErrorAction Stop/);
    const plist = plistFor({ node: '/usr/local/bin/node', script: '/a&b/cli.js' }, 'cc-cost');
    assert.match(plist, /<string>com\.cc-cost\.sync<\/string>/);
    assert.match(plist, /<string>\/a&#38;b\/cli\.js<\/string>/);
    assert.match(plist, /<key>Hour<\/key>\s*<integer>10<\/integer>/);
    assert.match(plist, /<key>Minute<\/key>\s*<integer>23<\/integer>/);
    const units = systemdUnits({ node: '/usr/bin/node', script: '/opt/cc-cost/cli.js' });
    assert.match(units.service, /ExecStart="\/usr\/bin\/node" "\/opt\/cc-cost\/cli\.js" sync --quiet/);
    assert.match(units.timer, /OnCalendar=\*-\*-\* 10:23:00/);
    assert.match(units.timer, /Persistent=true/);
});

for (const platform of PLATFORMS) {
    test(`${platform}: install, read back, remove`, () => {
        const { sys } = fakeSystem(platform);
        assert.equal(scheduleInstalled(sys), false);
        assert.equal(scheduledRunner(sys), undefined);
        assert.equal(removeSchedule(sys, en), undefined, 'nothing to remove');

        const r = installSchedule(sys, runner, en);
        assert.equal(r.ok, true);
        assert.match(r.what, /, 10:23$/);
        assert.equal(scheduleInstalled(sys), true);
        assert.deepEqual(scheduledRunner(sys), runner, 'the paths come back unescaped');
        // a second install replaces the first
        assert.equal(installSchedule(sys, { ...runner, node: '/new/node' }, en).ok, true);
        assert.deepEqual(scheduledRunner(sys), { ...runner, node: '/new/node' });

        assert.equal(removeSchedule(sys, en), r.what.replace(/, 10:23$/, ''));
        assert.equal(scheduleInstalled(sys), false);
        assert.equal(scheduledRunner(sys), undefined);
    });

    test(`${platform}: a failed install says why and leaves nothing that reads as installed`, () => {
        const fail = { darwin: 'bootstrap', linux: 'enable', win32: 'Register-ScheduledTask' }[platform];
        const { sys } = fakeSystem(platform, { fail: [fail] });
        assert.deepEqual(installSchedule(sys, runner, en), { ok: false, what: `${fail} failed` });
        assert.equal(scheduleInstalled(sys), false);
        assert.equal(scheduledRunner(sys), undefined);
    });
}

test('darwin: the plist under ~/Library/LaunchAgents, named by the task, in the user\'s gui domain', () => {
    const { sys, calls } = fakeSystem('darwin', { fail: ['bootout'] }); // not loaded yet: fine
    const plist = path.join(sys.home, 'Library', 'LaunchAgents', 'com.cc-cost-test.sync.plist');
    assert.deepEqual(installSchedule(sys, runner, en), { ok: true, what: `${plist}, 10:23` });
    assert.deepEqual(calls, [
        ['launchctl', 'bootout', 'gui/501/com.cc-cost-test.sync'],
        ['launchctl', 'bootstrap', 'gui/501', plist],
    ]);
    assert.equal(removeSchedule(sys, en), plist);
    assert.deepEqual(calls.at(-1), ['launchctl', 'bootout', 'gui/501/com.cc-cost-test.sync']);
    assert.equal(fs.existsSync(plist), false);
    // without CC_COST_TASK, 2.0's label
    const plain = fakeSystem('darwin', { env: {} });
    installSchedule(plain.sys, runner, en);
    assert.ok(fs.existsSync(path.join(plain.sys.home, 'Library', 'LaunchAgents', 'com.cc-cost.sync.plist')));
});

test('linux: units in XDG_CONFIG_HOME or ~/.config, named by the task', () => {
    const { sys, calls } = fakeSystem('linux');
    const dir = path.join(sys.home, '.config', 'systemd', 'user');
    assert.deepEqual(installSchedule(sys, runner, en), { ok: true, what: `${path.join(dir, 'cc-cost-test.timer')}, 10:23` });
    assert.deepEqual(fs.readdirSync(dir).sort(), ['cc-cost-test.service', 'cc-cost-test.timer']);
    assert.deepEqual(calls, [
        ['systemctl', '--user', '--version'],
        ['systemctl', '--user', 'daemon-reload'],
        ['systemctl', '--user', 'enable', '--now', 'cc-cost-test.timer'],
    ]);
    removeSchedule(sys, en);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(calls.slice(3), [
        ['systemctl', '--user', 'disable', '--now', 'cc-cost-test.timer'],
        ['systemctl', '--user', 'daemon-reload'],
    ]);

    const xdg = tempDir('cc-cost-xdg-');
    const other = fakeSystem('linux', { env: { XDG_CONFIG_HOME: xdg } });
    installSchedule(other.sys, runner, en);
    assert.deepEqual(fs.readdirSync(path.join(xdg, 'systemd', 'user')).sort(), ['cc-cost.service', 'cc-cost.timer']);
});

test('linux: without systemctl --user nothing is written', () => {
    const { sys } = fakeSystem('linux', { fail: ['--version'] });
    assert.deepEqual(installSchedule(sys, runner, en), { ok: false, what: en.setup.noSystemctl });
    assert.equal(fs.existsSync(path.join(sys.home, '.config')), false);
});

test('win32: Task Scheduler by name; a failure without stderr gives stdout', () => {
    const { sys, calls } = fakeSystem('win32');
    assert.deepEqual(installSchedule(sys, runner, en), { ok: true, what: 'Task Scheduler "cc-cost-test", 10:23' });
    assert.deepEqual(calls[0]!.slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
    assert.equal(removeSchedule(sys, en), 'Task Scheduler "cc-cost-test"');
    assert.deepEqual(calls.slice(-2), [['schtasks', '/Query', '/TN', 'cc-cost-test'], ['schtasks', '/Delete', '/TN', 'cc-cost-test', '/F']]);

    const quiet: Exec = () => ({ status: 1, stdout: 'Access is denied.\r\n', stderr: '' });
    assert.deepEqual(installSchedule({ ...sys, exec: quiet }, runner, en), { ok: false, what: 'Access is denied.' });
});

test('read back: a schedule cc-cost did not write gives no runner', () => {
    const win = fakeSystem('win32');
    win.setTask('-Command "something else"');
    assert.equal(scheduledRunner(win.sys), undefined);

    const mac = fakeSystem('darwin');
    const plist = path.join(mac.sys.home, 'Library', 'LaunchAgents', 'com.cc-cost-test.sync.plist');
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, '<plist><dict><key>Program</key><string>/bin/true</string></dict></plist>');
    assert.equal(scheduledRunner(mac.sys), undefined);

    const linux = fakeSystem('linux');
    const service = path.join(linux.sys.home, '.config', 'systemd', 'user', 'cc-cost-test.service');
    fs.mkdirSync(path.dirname(service), { recursive: true });
    fs.writeFileSync(service, '[Service]\nExecStart=/bin/true\n');
    assert.equal(scheduledRunner(linux.sys), undefined);
});

test('read back: a path with non-ASCII letters survives Windows\' console', () => {
    const { sys } = fakeSystem('win32');
    const r = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\Uğurcan\\cc-cost\\cli.js' };
    installSchedule(sys, r, en);
    assert.deepEqual(scheduledRunner(sys), r);
});

test('win32: whether the task is there is asked with the probes\' timeout; no answer in time is unknown, and removal still deletes', () => {
    const calls: unknown[] = [];
    const sys = (result: ReturnType<Exec>): System =>
        ({ platform: 'win32', home: tempDir(), env: { CC_COST_TASK: 'cc-cost-test' }, uid: 0, exec: (cmd, args, input, opts) => (calls.push([cmd, args, input, opts]), result) });
    assert.equal(scheduleInstalled(sys({ status: 0, stdout: '', stderr: '' })), true);
    assert.deepEqual(calls.pop(), ['schtasks', ['/Query', '/TN', 'cc-cost-test'], undefined, { timeout: PROBE_TIMEOUT }]);
    const slow = { status: null, stdout: '', stderr: 'spawnSync schtasks ETIMEDOUT', timedOut: true as const };
    assert.equal(scheduleInstalled(sys(slow)), undefined);
    assert.equal(scheduleInstalled(sys({ status: 1, stdout: '', stderr: 'not found' })), false);
    // removal on an unknown: the delete is run, and said done only when it worked
    const removal = (deleted: number) => {
        const calls: string[][] = [];
        const s: System = { platform: 'win32', home: tempDir(), env: { CC_COST_TASK: 'cc-cost-test' }, uid: 0,
            exec: (cmd, args) => (calls.push([cmd, ...args]), args[0] === '/Query' ? slow : { status: deleted, stdout: '', stderr: '' }) };
        return { what: removeSchedule(s, en), calls };
    };
    assert.deepEqual(removal(0), { what: fill(en.setup.taskScheduler, { task: 'cc-cost-test' }),
        calls: [['schtasks', '/Query', '/TN', 'cc-cost-test'], ['schtasks', '/Delete', '/TN', 'cc-cost-test', '/F']] });
    assert.equal(removal(1).what, undefined, 'there was none after all');
});
