import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { INDEX, OVERRIDES, decode, encode, headerPath, monthPath } from '../../src/archive/files.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { tr } from '../../src/i18n/tr.ts';
import { installHook } from '../../src/setup/hook.ts';
import { plistFor, systemdUnits, type Runner } from '../../src/setup/schedule.ts';
import type { RunResult } from '../../src/store/ssh.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { cli, data20, NOW, snapshot, world, type CliOptions, type World } from './harness.ts';

const D = en.doctor;
// the hook's command holds its paths with forward slashes
const fwd = (p: string) => p.replace(/\\/g, '/');
const text = (file: string) => fs.readFileSync(file, 'utf8');
const UTC = { timezone: 'UTC' };

// The lines and the --json findings of `doctor`, which exits 0 and changes neither the data folder nor the home
async function doctor(w: World, opts: CliOptions = {}) {
    const before = [snapshot(w.data), snapshot(w.home)];
    const plain = await cli(w, ['doctor'], opts);
    const json = await cli(w, ['doctor', '--json'], opts);
    assert.deepEqual([plain.code, plain.err, json.code, json.err], [0, '', 0, '']);
    assert.deepEqual([snapshot(w.data), snapshot(w.home)], before, 'nothing changed');
    return { lines: plain.out.split('\n'), json: JSON.parse(json.out) as Record<string, unknown>[] };
}

// The daily schedule as systemd holds it, running `r`
function schedule(w: World, r: Runner) {
    const dir = path.join(w.env.XDG_CONFIG_HOME!, 'systemd', 'user');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cc-cost-test.service'), systemdUnits(r).service);
    fs.writeFileSync(path.join(dir, 'cc-cost-test.timer'), systemdUnits(r).timer);
}

// A script with a package.json above it (holding `pkg`, written as it is), or none; in `root` when given
function script(pkg?: string, root = tempDir('cc-cost-pkg-')) {
    if (pkg !== undefined) {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'package.json'), pkg);
    }
    const file = path.join(root, 'dist', 'cli.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
}

// What doctor prints for these groups of entries
function shows(heading: string, groups: [string, string[]][]) {
    return [heading, ...groups.flatMap(([name, lines]) => ['', name, ...lines])];
}
// The findings of --json: the checks as 2.0 gave them, with the entry each is shown in
const found = (entry: { group: string; level: string; title: string; action?: string }, ...raw: object[]) => raw.map((r) => ({ ...r, ...entry }));
// Once setup has run (or a config was taken over by a first sync), a computer without a schedule gets a note
// (with no hook either: these computers have none)
const NO_SCHEDULE = { group: 'mac', level: 'note', title: D.noScheduleNoHook, action: D.noScheduleDo };
const noSchedule: [string, string[]] = ['This computer', [`  i ${D.noScheduleNoHook}`, `      → ${D.noScheduleDo}`]];
// A Linux with systemd's user manager running, which doctor asks before it says to run setup
const systemd: CliOptions = { deps: { exec: () => ({ status: 0, stdout: '', stderr: '' }) } };

test('doctor on a folder with nothing wrong: one line saying so; --json an empty list; --quiet nothing; in Turkish', async () => {
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    // another cc-cost 3 is no finding
    schedule(w, { node: process.execPath, script: script(JSON.stringify({ version: '3.0.0' })) });
    assert.deepEqual(await doctor(w), { lines: ['✓ ' + D.ok], json: [] });
    assert.deepEqual(await cli(w, ['doctor', '--quiet']), { code: 0, out: '', err: '' });
    assert.equal((await cli(w, ['doctor', '--lang', 'tr'])).out, '✓ ' + tr.doctor.ok);
    assert.equal((await cli(w, ['doctor'], { io: { color: true } })).out, '\x1b[32m✓ \x1b[39m' + D.ok);
});

test('doctor: a schedule or hook whose node or script is gone; paths under the home with ~', async () => {
    const claude = claudeDir({});
    const w = world({ claude: [claude] });
    const noNode = path.join(w.home, 'nvm', 'v20', 'node');
    schedule(w, { node: noNode, script: script() });
    const gone = path.join(w.home, 'gone', 'cli.js');
    const settings = path.join(claude, 'settings.json');
    installHook({ node: process.execPath, script: gone }, settings);
    const schedTitle = fill(D.missing, { what: D.schedule });
    const hookTitle = fill(D.missing, { what: D.hook });
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 2 problems', [['This computer', [
            `  ✗ ${schedTitle}`, `      ${path.join('~', 'nvm', 'v20', 'node')}`, '      → cc-cost setup',
            `  ✗ ${hookTitle}`, `      ${settings}`, '      ~/gone/cli.js', '      → cc-cost setup (fixes both)',
        ]]]),
        json: [
            ...found({ group: 'mac', level: 'problem', title: schedTitle, action: 'cc-cost setup' }, { check: 'missing', runs: 'schedule', path: noNode }),
            ...found({ group: 'mac', level: 'problem', title: hookTitle, action: D.setupBoth }, { check: 'missing', runs: 'hook', file: settings, path: fwd(gone) }),
        ],
    });
    // findings are not a success: --quiet does not hide them
    const quiet = await cli(w, ['doctor', '--quiet']);
    assert.deepEqual(quiet, { code: 0, out: (await cli(w, ['doctor'])).out, err: '' });
    assert.equal(JSON.parse((await cli(w, ['doctor', '--json', '--quiet'])).out).length, 2);
});

test('doctor: a schedule or hook running a cc-cost older than 3, by the version in the nearest package.json above the script; its folder shown once', async () => {
    const dirs = [claudeDir({}), claudeDir({}), claudeDir({})];
    const w = world({ claude: dirs });
    const old = script(JSON.stringify({ version: '2.0.0' }));
    schedule(w, { node: process.execPath, script: old });
    // a second 2.0, a 3.0, and the first 2.0 again
    const other = script(JSON.stringify({ version: '2.1.4' }));
    const hooks = [other, script(JSON.stringify({ version: '3.0.0' })), old];
    hooks.forEach((s, i) => installHook({ node: process.execPath, script: s }, path.join(dirs[i]!, 'settings.json')));
    const settings = (i: number) => path.join(dirs[i]!, 'settings.json');
    const root = (s: string) => path.dirname(path.dirname(s));
    const sched = { group: 'mac', level: 'problem', title: fill(D.oldVersion, { what: D.schedule, version: '2.0.0' }), action: fill(D.uninstallOther, { version: '2.0' }) };
    const hook0 = { group: 'mac', level: 'problem', title: fill(D.oldVersion, { what: D.hook, version: '2.1.4' }), action: fill(D.uninstallOther, { version: '2.1' }) };
    const hook2 = { group: 'mac', level: 'problem', title: fill(D.oldVersion, { what: D.hook, version: '2.0.0' }), action: fill(D.setupAll, { n: 3 }) };
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 3 problems', [['This computer', [
            `  ✗ ${sched.title}`, `      ${root(old)}`, `      → ${sched.action}`,
            `  ✗ ${hook0.title}`, `      ${settings(0)}`, `      ${root(other)}`, `      → ${hook0.action}`,
            `  ✗ ${hook2.title}`, `      ${settings(2)}`, `      → ${hook2.action}`,
        ]]]),
        json: [
            ...found(sched, { check: 'oldVersion', runs: 'schedule', script: old, version: '2.0.0' }),
            ...found(hook0, { check: 'oldVersion', runs: 'hook', file: settings(0), script: fwd(other), version: '2.1.4' }),
            ...found(hook2, { check: 'oldVersion', runs: 'hook', file: settings(2), script: fwd(old), version: '2.0.0' }),
        ],
    });
    assert.equal(fill(D.uninstallOther, { version: '2.0' }), 'cc-cost setup, then uninstall cc-cost 2.0 the way you installed it');
});

test('doctor: a version that cannot be read (no package.json above the script, none in it, not a number, a file cut off) counts as older than 3 and is said', async () => {
    const dirs = [claudeDir({}), claudeDir({}), claudeDir({})];
    const w = world({ claude: dirs });
    const none = script();
    schedule(w, { node: process.execPath, script: none });
    const pkgs: [string, unknown][] = [[JSON.stringify({ name: 'cc-cost' }), undefined], [JSON.stringify({ version: 'next' }), 'next'], ['cut off', undefined]];
    const hooks = pkgs.map(([pkg]) => script(pkg));
    hooks.forEach((s, i) => installHook({ node: process.execPath, script: s }, path.join(dirs[i]!, 'settings.json')));
    const title = (what: string) => fill(D.unknownVersion, { what });
    const all = fill(D.setupAll, { n: 4 });
    const { lines, json } = await doctor(w);
    assert.deepEqual(lines, shows('cc-cost doctor · 4 problems', [['This computer', [
        `  ✗ ${title(D.schedule)}`, `      ${none}`, '      → cc-cost setup',
        ...hooks.flatMap((s, i) => [`  ✗ ${title(D.hook)}`, `      ${path.join(dirs[i]!, 'settings.json')}`, `      ${path.dirname(path.dirname(s))}`, `      → ${all}`]),
    ]]]));
    assert.deepEqual(json, [
        ...found({ group: 'mac', level: 'problem', title: title(D.schedule), action: 'cc-cost setup' }, { check: 'oldVersion', runs: 'schedule', script: none }),
        ...pkgs.flatMap(([, version], i) => found({ group: 'mac', level: 'problem', title: title(D.hook), action: all }, {
            check: 'oldVersion', runs: 'hook', file: path.join(dirs[i]!, 'settings.json'), script: fwd(hooks[i]!), ...(version !== undefined && { version }),
        })),
    ]);
});

test('doctor: a hook in a settings.json that does not parse is no finding: Claude Code reports that file itself', async () => {
    const claude = claudeDir({});
    fs.writeFileSync(path.join(claude, 'settings.json'), '{ cut off');
    assert.deepEqual(await doctor(world({ claude: [claude] })), { lines: ['✓ ' + D.ok], json: [] });
});

test('doctor: two machines holding the same sessions (a ghost): the one updated last kept, the other an entry with its last update; a call without a session id is no session', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1'), call('2', { sessionId: 's2' }), call('3', { sessionId: undefined })] });
    const [early, late] = ['2026-09-11T12:00:00.000Z', NOW.toISOString()];
    for (const ghostFirst of [true, false]) {
        const w = world({ config: { machine: 'mac', ...UTC }, claude: [claude] });
        const ghost = world({ config: { machine: '10.0.0.12' }, claude: [claude], data: w.data });
        const [g, m] = ghostFirst ? [early, late] : [late, early];
        assert.equal((await cli(ghost, ['sync', '--offline'], { io: { now: () => new Date(g) } })).code, 0);
        assert.equal((await cli(w, ['sync', '--offline'], { io: { now: () => new Date(m) } })).code, 0);
        const [keep, drop] = ghostFirst ? ['mac', '10.0.0.12'] : ['10.0.0.12', 'mac'];
        const entry = { group: 'machines', level: 'warning', title: `${drop} — last update yesterday 12:00,`, action: `cc-cost forget ${drop}` };
        assert.deepEqual(await doctor(w, systemd), {
            lines: shows('cc-cost doctor · 2 notes', [noSchedule, ['Machines', [
                `  ! ${entry.title}`, `      and holds 2 sessions ${keep} also has (counted twice)`, `      → cc-cost forget ${drop}`,
            ]]]),
            json: [...found(NO_SCHEDULE, { check: 'noSchedule' }), ...found(entry, { check: 'sharedSessions', machines: ['10.0.0.12', 'mac'], updated: [g, m], sessions: 2, keep })],
        });
    }
});

test('doctor: a ghost whose header has no update date is the one to forget, named before mac or after it; one session', async () => {
    for (const ghost of ['10.0.0.12', 'old-pc']) {
        const claude = claudeDir({ 'a.jsonl': [call('1')] });
        const data = await data20('mac', claude);
        await data20(ghost, claude, data);
        const header = path.join(data, 'machines', `${ghost}.json`);
        const { updated: _, ...rest } = JSON.parse(text(header));
        fs.writeFileSync(header, JSON.stringify(rest));
        const w = world({ data });
        const { lines, json } = await doctor(w);
        const at = lines.indexOf(`  ! ${ghost} — still in the 2.0 form,`);
        assert.deepEqual(lines.slice(at, at + 3), [
            `  ! ${ghost} — still in the 2.0 form,`, '      and holds 1 session mac also has (counted twice)', `      → cc-cost forget ${ghost}`,
        ]);
        const shared = json.filter((f) => f.check === 'sharedSessions').map(({ group, title, ...f }) => f);
        const first = ghost < 'mac';
        const mac = (shared[0]!.updated as (string | null)[])[first ? 1 : 0];
        assert.equal(typeof mac, 'string');
        assert.deepEqual(shared, [{
            check: 'sharedSessions', machines: first ? [ghost, 'mac'] : ['mac', ghost], updated: first ? [null, mac] : [mac, null],
            sessions: 1, keep: 'mac', level: 'warning', action: `cc-cost forget ${ghost}`,
        }]);
    }
});

test('doctor: machines still in the old form, one entry each with its last update; cc-cost.mjs totals, which have no session, are not shared sessions', async () => {
    const data = await data20('old-pc', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] }));
    const header = path.join(data, 'machines', 'old-pc.json');
    fs.writeFileSync(header, JSON.stringify({ ...JSON.parse(text(header)), updated: '2026-09-12T09:30:00.000Z' }));
    const days = { '2026-01-02': { 'claude-opus-5': [1, 1, 1, 1, 1, 1] } };
    fs.writeFileSync(path.join(data, 'pc.json'), JSON.stringify({ host: 'mjs', days }));
    fs.writeFileSync(path.join(data, 'pc2.json'), JSON.stringify({ host: 'mjs2', days, updated: '2026-09-01T08:00:00Z' }));
    const w = world({ data, config: UTC });
    const entry = (machine: string, title: string) => ({ group: 'machines', level: 'warning', title: `${machine} — ${title}`, action: fill(D.oldFormDo, { machine }) });
    const mjs = entry('mjs', 'still in the 2.0 form');
    const mjs2 = entry('mjs2', 'still in the 2.0 form, last update 1 Sep 08:00');
    const old = entry('old-pc', 'still in the 2.0 form, last update today 09:30');
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 3 notes', [['Machines', [mjs, mjs2, old].flatMap((e) => [`  ! ${e.title}`, `      → ${e.action}`])]]),
        json: [...found(mjs, { check: 'oldForm', machine: 'mjs' }), ...found(mjs2, { check: 'oldForm', machine: 'mjs2' }), ...found(old, { check: 'oldForm', machine: 'old-pc' })],
    });
    assert.equal(old.action, 'run cc-cost 3 on old-pc once, or if it will never sync again: cc-cost forget old-pc');
});

test('doctor: a machine converted whose cc-cost 2 still writes its old files, by their header newer than its own; an older, undated or damaged one is not that', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const w = world({ claude: [claude], config: { ...UTC, machine: 'mac' }, data: await data20('mac', claude) });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    fs.rmSync(path.join(w.data, 'backup'), { recursive: true });
    const header = path.join(w.data, 'machines', 'mac.json');
    assert.equal(fs.existsSync(header), false, 'converted');
    // the cc-cost 2 copy writes again: the header 2.0 writes, with the day of its last write
    await data20('mac', claude, w.data);
    const write = (updated?: string) => fs.writeFileSync(header, JSON.stringify({ ...JSON.parse(text(header)), updated }));
    const ours = (r: Awaited<ReturnType<typeof doctor>>) => ({ lines: r.lines.filter((l) => l.includes('mac —')), json: r.json.filter((f) => f.machine === 'mac' || f.check === 'problem') });

    // the sync above wrote the new header at NOW, 12:00
    write('2026-09-12T12:30:00.000Z');
    const entry = { group: 'machines', level: 'warning', title: 'mac — cc-cost 2 still writes its old files after the conversion (last today 12:30)', action: D.stillWritesDo };
    const stale = await doctor(w, systemd);
    assert.deepEqual(ours(stale), {
        lines: [`  ! ${entry.title}`],
        json: found(entry, { check: 'oldStillWrites', machine: 'mac', updated: NOW.toISOString(), oldUpdated: '2026-09-12T12:30:00.000Z' }),
    });
    // 2.0's list of machines is still in use there: not named as a leftover
    const leftover = (r: Awaited<ReturnType<typeof doctor>>) => r.json.filter((f) => f.check === 'leftover').map((f) => f.file);
    assert.ok(fs.existsSync(path.join(w.data, 'machines', 'index.json')));
    assert.deepEqual(leftover(stale), []);
    assert.equal(D.stillWritesDo, 'update or remove that cc-cost 2 copy; the next cc-cost 3 sync there reads its transcripts again');

    for (const updated of ['2026-09-12T11:00:00.000Z', undefined]) {
        write(updated);
        const r = await doctor(w, systemd);
        assert.deepEqual(ours(r), { lines: [], json: [] }, String(updated));
        assert.deepEqual(leftover(r), ['machines/index.json'], String(updated));
    }
    fs.writeFileSync(header, '{"cut');
    const r = ours(await doctor(w, systemd));
    assert.deepEqual(r.json.map((f) => f.check), ['problem']);
    assert.equal(r.lines.some((l) => l.includes(D.stillWrites.split(' (')[0]!)), false);

    // a new header without a date (schema 3, which only 2.0 wrote, by hand) counts as older than any
    fs.rmSync(header);
    await data20('mac', claude, w.data);
    write('2026-09-12T11:00:00.000Z');
    const fresh = path.join(w.data, ...headerPath('mac').split('/'));
    const { updated: _, ...undated } = decode(headerPath('mac'), text(fresh)) as Record<string, unknown>;
    fs.writeFileSync(fresh, encode(headerPath('mac'), { ...undated, schema: 3 }));
    assert.deepEqual(ours(await doctor(w, systemd)).json.map((f) => f.check), ['oldStillWrites']);
});

test('doctor with an unreachable server: the local checks, and ssh\'s message with the hint as one entry of the data folder; exit 0', async () => {
    const w = world({ config: { remote: 'pi@host:data' }, data: '' });
    const noNode = path.join(w.home, 'nvm', 'v20', 'node');
    schedule(w, { node: noNode, script: script() });
    const refused = 'ssh: connect to host host port 22: Connection refused';
    const down = async (): Promise<RunResult> => ({ status: 255, stdout: Buffer.alloc(0), stderr: refused });
    const before = snapshot(w.home);
    const plain = await cli(w, ['doctor'], { deps: { runner: down } });
    const json = await cli(w, ['doctor', '--json'], { deps: { runner: down } });
    const unreachable = fill(en.remoteFailed, { remote: 'pi@host:data', reason: refused });
    assert.deepEqual(plain, { code: 0, out: shows('cc-cost doctor · 2 problems', [
        ['This computer', [`  ✗ ${fill(D.missing, { what: D.schedule })}`, `      ${path.join('~', 'nvm', 'v20', 'node')}`, '      → cc-cost setup']],
        ['Data folder', [`  ✗ ${unreachable}`, `      ${en.sshHint.refused}`]],
    ]).join('\n'), err: '' });
    assert.deepEqual([json.code, json.err], [0, '']);
    assert.deepEqual(JSON.parse(json.out), [
        ...found({ group: 'mac', level: 'problem', title: fill(D.missing, { what: D.schedule }), action: 'cc-cost setup' }, { check: 'missing', runs: 'schedule', path: noNode }),
        ...found({ group: 'data', level: 'problem', title: unreachable }, { check: 'server', remote: 'pi@host:data', reason: refused }),
    ]);
    assert.deepEqual(snapshot(w.home), before, 'nothing changed');
});

test('doctor with a remote that does not parse: its message as the server entry; exit 0', async () => {
    const w = world({ config: { remote: 'pi@host:2222:data' }, data: '' });
    const runner = async () => assert.fail('no ssh for an address that does not parse');
    const plain = await cli(w, ['doctor'], { deps: { runner } });
    const json = await cli(w, ['doctor', '--json'], { deps: { runner } });
    const bad = fill(en.setup.remoteInvalid, { remote: 'pi@host:2222:data' });
    assert.deepEqual(plain, { code: 0, out: shows('cc-cost doctor · 1 problem', [['Data folder', [`  ✗ ${bad}`]]]).join('\n'), err: '' });
    assert.deepEqual(JSON.parse(json.out), found({ group: 'data', level: 'problem', title: bad }, { check: 'server', remote: 'pi@host:2222:data', reason: bad }));
    // the reason in the run's language
    const turkish = await cli(w, ['doctor', '--json', '--lang', 'tr'], { deps: { runner } });
    assert.equal(JSON.parse(turkish.out)[0].reason, fill(tr.setup.remoteInvalid, { remote: 'pi@host:2222:data' }));
});

test('doctor: a data folder that cannot be read for another reason is not a finding: the error goes on', async () => {
    const w = world({ data: path.join(tempDir(), 'a-file') });
    fs.writeFileSync(w.data, '');
    await assert.rejects(cli(w, ['doctor']), { code: 'ENOTDIR' });
});

test('doctor: files of the archive that do not load: under their machine, or in the data folder; a missing month a warning', async () => {
    const w = world({ config: { machine: 'pc', ...UTC }, claude: [claudeDir({ 'a.jsonl': [call('1')] })] });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    fs.rmSync(path.join(w.data, ...monthPath('pc', '2026-09').split('/')));
    fs.writeFileSync(path.join(w.data, ...headerPath('broken').split('/')), 'cut off');
    fs.writeFileSync(path.join(w.data, 'old.json'), 'cut off');
    const broken = { group: 'machines', level: 'problem', title: `broken — ${headerPath('broken')}: ${D.problem.damaged}`, action: D.problemDo.damaged };
    const pc = { group: 'machines', level: 'warning', title: 'pc — last update today 12:00,', action: D.problemDo.missing };
    const loose = { group: 'data', level: 'problem', title: `old.json: ${D.problem.damaged}`, action: D.problemDo.damaged };
    assert.deepEqual(await doctor(w, systemd), {
        lines: shows('cc-cost doctor · 2 problems, 2 notes', [
            noSchedule,
            ['Machines', [
                `  ✗ ${broken.title}`, `      → ${broken.action}`,
                `  ! ${pc.title}`, `      and ${monthPath('pc', '2026-09')}: ${D.problem.missing}`, `      → ${pc.action}`,
            ]],
            ['Data folder', [`  ✗ ${loose.title}`, `      → ${loose.action}`]],
        ]),
        json: [
            ...found(NO_SCHEDULE, { check: 'noSchedule' }),
            ...found(broken, { check: 'problem', file: headerPath('broken'), kind: 'damaged' }),
            ...found(pc, { check: 'problem', file: monthPath('pc', '2026-09'), kind: 'missing' }),
            ...found(loose, { check: 'problem', file: 'old.json', kind: 'damaged' }),
        ],
    });
});

test('doctor: a machine with several facts: one entry, the strongest level, commas, "and" before the last; forget before fixing its files', async () => {
    const data = await data20('old-pc', claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s' })] }));
    fs.writeFileSync(path.join(data, ...'machines/old-pc/2026-09.json'.split('/')), 'cut off');
    assert.deepEqual((await doctor(world({ data }))).lines, shows('cc-cost doctor · 1 problem', [['Machines', [
        '  ✗ old-pc — still in the 2.0 form,', `      and machines/old-pc/2026-09.json: ${D.problem.damaged}`, `      → ${D.problemDo.damaged}`,
    ]]]));

    // a ghost that holds this machine's session and lost a month
    const claude = claudeDir({ 'a.jsonl': [call('1'), call('2', { sessionId: 'aug', timestamp: '2026-08-20T10:00:00.000Z' })] });
    const w = world({ config: { machine: 'mac', ...UTC }, claude: [claude] });
    const ghost = world({ config: { machine: 'ghost' }, claude: [claude], data: w.data });
    assert.equal((await cli(ghost, ['sync', '--offline'], { io: { now: () => new Date('2026-09-11T12:00:00Z') } })).code, 0);
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    fs.rmSync(path.join(w.data, ...monthPath('ghost', '2026-08').split('/')));
    assert.deepEqual((await doctor(w, systemd)).lines, shows('cc-cost doctor · 2 notes', [noSchedule, ['Machines', [
        '  ! ghost — last update yesterday 12:00,',
        '      holds 1 session mac also has (counted twice),',
        `      and ${monthPath('ghost', '2026-08')}: ${D.problem.missing}`,
        '      → cc-cost forget ghost',
    ]]]));
});

// A copy is known by the path it declares inside (.cc-cost), or for 2.0's .json by the exact names services give; other
// names that look like copies are not copies
test('doctor: copies a sync service made of a file two machines changed at once, one entry per original file', async () => {
    const w = world();
    fs.mkdirSync(path.join(w.data, 'machines', 'mac'), { recursive: true });
    const index = "machines/index (Mac's conflicted copy 2026-12-20).cc-cost", month = 'machines/mac/2026-12 (1).cc-cost';
    fs.writeFileSync(path.join(w.data, ...index.split('/')), encode(INDEX, { machines: [], old: [] }));
    fs.writeFileSync(path.join(w.data, ...month.split('/')), encode(monthPath('mac', '2026-12'), {}));
    const copies = ['notes (1).json', 'notes (2).json', 'pricing (Mac’s conflicted copy 2026-10-02).json', 'x.sync-conflict-20261201-101010-ABCDEFG.json'];
    // the originals beside them; 'lone (1).json' has none, so it is a 2.0 file of its own, not a copy
    for (const f of [...copies, 'notes.json', 'pricing.json', 'x.json', 'a-conflict-1.json', 'lone (1).json', 'notes (1).txt', 'v(1)']) fs.writeFileSync(path.join(w.data, f), '{"overrides":{}}');
    const one = (file: string) => ({ group: 'data', level: 'warning', title: fill(D.conflicts, { n: 1, file }), action: fill(D.conflictsDo, { n: 1, file }) });
    const notes = { group: 'data', level: 'warning', title: '2 conflicted copies of notes.json, made by the sync service', action: 'compare with notes.json, then delete them' };
    // no machine in the 2.0 form: the original pricing.json is a leftover too
    const left = { group: 'data', level: 'note', title: fill(D.leftovers, { n: 1, files: 'pricing.json' }), action: fill(D.leftoversDo, { n: 1 }) };
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 6 notes', [['Data folder', [
            `  ! ${one(INDEX).title}`, `      ${index}`, `      → ${one(INDEX).action}`,
            `  ! ${one(monthPath('mac', '2026-12')).title}`, `      ${month}`, `      → ${one(monthPath('mac', '2026-12')).action}`,
            `  ! ${notes.title}`, '      notes (1).json  … and 1 more', `      → ${notes.action}`,
            `  ! ${one('pricing.json').title}`, `      ${copies[2]}`, '      → compare with pricing.json, then delete it',
            `  ! ${one('x.json').title}`, `      ${copies[3]}`, '      → compare with x.json, then delete it',
            `  i ${left.title}`, `      ${D.leftoverPrices}`, `      → ${left.action}`,
        ]]]),
        json: [
            ...found(one(INDEX), { check: 'conflict', file: index }),
            ...found(one(monthPath('mac', '2026-12')), { check: 'conflict', file: month }),
            ...found(notes, { check: 'conflict', file: copies[0] }, { check: 'conflict', file: copies[1] }),
            ...found(one('pricing.json'), { check: 'conflict', file: copies[2] }),
            ...found(one('x.json'), { check: 'conflict', file: copies[3] }),
            ...found(left, { check: 'leftover', file: 'pricing.json' }),
        ],
    });
    assert.equal(one('a.json').title, 'a conflicted copy of a.json, made by the sync service');
});

test('doctor: models without a price, one entry under Prices', async () => {
    const unknown = { ...call('2'), message: { ...call('2').message, model: 'claude-nova-1' } };
    const w = world({ claude: [claudeDir({ 'a.jsonl': [call('1'), unknown] })] });
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    const entry = { group: 'prices', level: 'warning', title: 'No price for claude-nova-1: its usage is left out of totals', action: fill(D.unpricedDo, { model: 'claude-nova-1' }) };
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 1 note', [['Prices', [
            `  ! ${entry.title}`,
            '      → cc-cost pricing --refresh; if the pricing page does not list it yet, add it under "overrides"',
            '        in pricing.cc-cost in the data folder, in $ per million tokens (input, write 5m, write 1h, read, output),',
            '        like "claude-nova-1": [5, 6.25, 10, 0.5, 25]',
        ]]]),
        json: found(entry, { check: 'unpriced', model: 'claude-nova-1' }),
    });
});

test('doctor: the backup folder the conversion left, with its days and size, a note', async () => {
    const w = world();
    for (const [dir, n] of [['2026-12-01', 1500], ['2026-12-01-2', 600]] as const) {
        fs.mkdirSync(path.join(w.data, 'backup', dir, 'machines'), { recursive: true });
        fs.writeFileSync(path.join(w.data, 'backup', dir, 'machines', 'pc.json'), 'x'.repeat(n));
    }
    const entry = { group: 'data', level: 'note', title: 'backup/ keeps the 2.0 files from the conversion (1 Dec, 3 KB)', action: D.backupDo };
    assert.deepEqual(await doctor(w), {
        lines: shows('cc-cost doctor · 1 note', [['Data folder', [`  i ${entry.title}`, `      → ${entry.action}`]]]),
        json: found(entry, { check: 'backup', dates: ['2026-12-01', '2026-12-01-2'], bytes: 2100 }),
    });
});

test("doctor: 2.0's list of machines and pricing.json once no machine is in the 2.0 form, a note; pricing.json only once a sync has nothing to copy from it", async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const w = world({ claude: [claude], config: { ...UTC, machine: 'pc' }, data: await data20('pc', claude) });
    const index = path.join(w.data, 'machines', 'index.json');
    fs.writeFileSync(path.join(w.data, 'pricing.json'), JSON.stringify({ overrides: { 'claude-nova-1': [1, 1, 1, 1, 1] } }));
    const leftovers = async () => {
        const { lines, json } = await doctor(w, systemd);
        const at = lines.findIndex((l) => l.startsWith('  i ') && l.includes('left from 2.0'));
        return { lines: at < 0 ? [] : lines.slice(at, at + 3).filter((l) => !l.startsWith('  i backup/')), json: json.filter((f) => f.check === 'leftover') };
    };
    // pc still in the 2.0 form
    assert.ok(fs.existsSync(index));
    assert.deepEqual(await leftovers(), { lines: [], json: [] });

    // converted, with no pricing.cc-cost yet: pricing.json's prices are not anywhere else
    assert.equal((await cli(w, ['sync', '--offline'])).code, 0);
    fs.rmSync(path.join(w.data, 'pricing.cc-cost'));
    const one = { group: 'data', level: 'note', title: 'machines/index.json is left from 2.0, and every machine runs cc-cost 3', action: 'delete it' };
    assert.deepEqual(await leftovers(), { lines: [`  i ${one.title}`, '      → delete it'], json: found(one, { check: 'leftover', file: 'machines/index.json' }) });

    fs.writeFileSync(path.join(w.data, 'pricing.cc-cost'), encode(OVERRIDES, { overrides: { 'claude-nova-1': [1, 1, 1, 1, 1] } }));
    const both = { group: 'data', level: 'note', title: 'machines/index.json, pricing.json are left from 2.0, and every machine runs cc-cost 3', action: 'delete them' };
    assert.deepEqual(await leftovers(), {
        lines: [`  i ${both.title}`, `      ${D.leftoverPrices}`, '      → delete them'],
        json: found(both, { check: 'leftover', file: 'machines/index.json' }, { check: 'leftover', file: 'pricing.json' }),
    });
});

// The owner's data folder on 2026-12-20: the schedule and the hook still on a 2.0 under nvm, a ghost of this Mac in the
// 2.0 form, a Windows PC not converted yet, five conflicted copies of 2.0's pricing.json and the conversion's backup
async function owners() {
    const now = new Date('2026-12-20T15:39:15Z');
    const shared = claudeDir({ 'a.jsonl': Array.from({ length: 24 }, (_, i) => call(String(i), { sessionId: `s${i}` })) });
    const data = await data20('10.0.0.12', shared);
    await data20('OFFICE-PC', claudeDir({ 'b.jsonl': [call('90', { sessionId: 'office' })] }), data);
    const dated = (machine: string, updated: string) => {
        const header = path.join(data, 'machines', `${machine}.json`);
        fs.writeFileSync(header, JSON.stringify({ ...JSON.parse(text(header)), updated }));
    };
    dated('10.0.0.12', '2026-10-30T18:27:48.000Z');
    dated('OFFICE-PC', '2026-12-20T10:32:00.000Z');
    const w = world({ data, config: { machine: 'work-mac.local', timezone: 'Europe/Istanbul' } });
    const claude = path.join(w.home, '.claude');
    fs.cpSync(shared, claude, { recursive: true });
    w.env.CLAUDE_CONFIG_DIR = claude;
    assert.equal((await cli(w, ['sync', '--offline'], { io: { now: () => now } })).code, 0);
    // 2.0's pricing.json, and the copies the sync service made of it
    for (const f of [
        'pricing.json',
        'pricing (OFFICE-PC\'s conflicted copy 2026-11-04).json',
        ...['2026-10-26', '2026-12-04', '2026-12-07', '2026-12-16'].map((d) => `pricing (Work Mac’s conflicted copy ${d}).json`),
    ]) fs.writeFileSync(path.join(data, f), '{"overrides":{}}');
    fs.mkdirSync(path.join(data, 'backup', '2026-12-20', 'machines'), { recursive: true });
    fs.writeFileSync(path.join(data, 'backup', '2026-12-20', 'machines', 'work-mac.local.json'), 'x'.repeat(82000));
    const pkg = path.join(w.home, '.nvm', 'versions', 'node', 'v25.9.0', 'lib', 'node_modules', '@ugurcandede', 'cc-cost');
    const old = { node: process.execPath, script: script(JSON.stringify({ name: '@ugurcandede/cc-cost', version: '2.0.0' }), pkg) };
    const plist = path.join(w.home, 'Library', 'LaunchAgents', 'com.cc-cost-test.sync.plist');
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, plistFor(old, 'cc-cost-test'));
    installHook(old, path.join(claude, 'settings.json'));
    return { w, opts: { io: { platform: 'darwin' as const, now: () => now } } };
}

test('doctor on the owner\'s data folder: the approved layout, in English and Turkish', async () => {
    const { w, opts } = await owners();
    const { lines, json } = await doctor(w, opts);
    // shown with this system's separator
    const pkg = path.join('~', '.nvm', 'versions', 'node', 'v25.9.0', 'lib', 'node_modules', '@ugurcandede', 'cc-cost');
    const hook = path.join('~', '.claude', 'settings.json');
    assert.deepEqual(lines, [
        'cc-cost doctor · 2 problems, 4 notes',
        '',
        'This Mac',
        '  ✗ The daily schedule runs cc-cost 2.0.0',
        `      ${pkg}`,
        '      → cc-cost setup, then with Node v25.9.0 active: npm uninstall -g @ugurcandede/cc-cost (the 2.0 copy)',
        '  ✗ The SessionEnd hook runs cc-cost 2.0.0',
        `      ${hook}`,
        '      → cc-cost setup (fixes both)',
        '',
        'Machines',
        '  ! 10.0.0.12 — still in the 2.0 form, last update 30 Oct 21:27,',
        '      and holds 24 sessions work-mac.local also has (counted twice)',
        '      → cc-cost forget 10.0.0.12',
        '  ! OFFICE-PC — still in the 2.0 form, last update today 13:32',
        '      → run cc-cost 3 on OFFICE-PC once, or if it will never sync again: cc-cost forget OFFICE-PC',
        '',
        'Data folder',
        '  ! 5 conflicted copies of pricing.json, made by the sync service',
        '      pricing (OFFICE-PC\'s conflicted copy 2026-11-04).json  … and 4 more',
        '      → compare with pricing.json, then delete them',
        '  i backup/ keeps the 2.0 files from the conversion (20 Dec, 81 KB)',
        '      → delete it once every machine runs cc-cost 3',
    ]);
    // one object per check, as before, with the entry it is shown in
    assert.deepEqual(json.map((f) => [f.check, f.group, f.level]), [
        ['oldVersion', 'mac', 'problem'], ['oldVersion', 'mac', 'problem'],
        ['sharedSessions', 'machines', 'warning'], ['oldForm', 'machines', 'warning'], ['oldForm', 'machines', 'warning'],
        ...Array(5).fill(['conflict', 'data', 'warning']), ['backup', 'data', 'note'],
    ]);
    assert.deepEqual(json[2], {
        check: 'sharedSessions', machines: ['10.0.0.12', 'work-mac.local'], updated: ['2026-10-30T18:27:48.000Z', '2026-12-20T15:39:15.000Z'],
        sessions: 24, keep: 'work-mac.local', group: 'machines', level: 'warning',
        title: '10.0.0.12 — still in the 2.0 form, last update 30 Oct 21:27,', action: 'cc-cost forget 10.0.0.12',
    });

    assert.deepEqual((await cli(w, ['doctor', '--lang', 'tr'], opts)).out.split('\n'), [
        'cc-cost doctor · 2 sorun, 4 not',
        '',
        'Bu Mac',
        '  ✗ Günlük zamanlama cc-cost 2.0.0 çalıştırıyor',
        `      ${pkg}`,
        '      → cc-cost setup, ardından Node v25.9.0 etkinken: npm uninstall -g @ugurcandede/cc-cost (2.0 kopyası)',
        '  ✗ SessionEnd hook\'u cc-cost 2.0.0 çalıştırıyor',
        `      ${hook}`,
        '      → cc-cost setup (ikisini de düzeltir)',
        '',
        'Makineler',
        '  ! 10.0.0.12 — hâlâ 2.0 biçiminde, son güncelleme 30 Eki 21:27,',
        '      ve work-mac.local makinesinde de olan 24 oturumu tutuyor (iki kez sayılıyor)',
        '      → cc-cost forget 10.0.0.12',
        '  ! OFFICE-PC — hâlâ 2.0 biçiminde, son güncelleme bugün 13:32',
        '      → OFFICE-PC makinesinde cc-cost 3\'ü bir kez çalıştır, ya da bir daha senkron etmeyecekse: cc-cost forget OFFICE-PC',
        '',
        'Veri klasörü',
        '  ! pricing.json dosyasının eşitleme servisinin yaptığı 5 çakışma kopyası',
        '      pricing (OFFICE-PC\'s conflicted copy 2026-11-04).json  … ve 4 tane daha',
        '      → pricing.json ile karşılaştır, sonra hepsini sil',
        '  i backup/ dönüşümden kalan 2.0 dosyalarını tutuyor (20 Ara, 81 KB)',
        '      → her makine cc-cost 3\'e geçince sil',
    ]);
});

test('doctor in a terminal: ✗ red, ! yellow, i dim, the heading, groups and actions bold; none with --no-color', async () => {
    const { w, opts } = await owners();
    const colored = (await cli(w, ['doctor'], { io: { ...opts.io, color: true } })).out.split('\n');
    assert.equal(colored[0], '\x1b[1mcc-cost doctor · 2 problems, 4 notes\x1b[22m');
    assert.equal(colored[2], '\x1b[1mThis Mac\x1b[22m');
    assert.equal(colored[3], '  \x1b[31m✗\x1b[39m The daily schedule runs cc-cost 2.0.0');
    assert.equal(colored[8], '      → \x1b[1mcc-cost setup (fixes both)\x1b[22m');
    assert.equal(colored[11], '  \x1b[33m!\x1b[39m 10.0.0.12 — still in the 2.0 form, last update 30 Oct 21:27,');
    assert.equal(colored[21], '  \x1b[2mi\x1b[22m backup/ keeps the 2.0 files from the conversion (20 Dec, 81 KB)');
    const plain = (await cli(w, ['doctor'], opts)).out;
    assert.equal((await cli(w, ['doctor', '--no-color'], { io: { ...opts.io, color: true } })).out, plain);
});

test('doctor: no schedule once setup has run is a note, which names the hook only when there is one; where no scheduler can be used, it says why instead of setup', async () => {
    const claude = claudeDir({});
    const w = world({ claude: [claude], config: { setup: true } });
    const note = async (opts: CliOptions) => (await doctor(w, opts)).json.map(({ group, ...f }) => f);
    // after setup --remove: setup stays set, the hook is gone too
    assert.deepEqual(await note(systemd), [{ check: 'noSchedule', level: 'note', title: D.noScheduleNoHook, action: D.noScheduleDo }]);
    assert.equal(D.noScheduleNoHook, 'No daily schedule and no SessionEnd hook: the numbers are current only after a cc-cost run');
    const failing = (fails: string) => (_: string, args: string[]) => ({ status: args.includes(fails) ? 1 : 0, stdout: '', stderr: 'Failed to connect to bus' });
    assert.deepEqual(await note({ deps: { exec: failing('--version') } }), [
        { check: 'noSchedule', reason: en.setup.noSystemctl, level: 'note', title: D.noScheduleNoHook, action: fill(D.noSchedulerNoHookDo, { reason: en.setup.noSystemctl }) },
    ]);
    installHook({ node: process.execPath, script: script(JSON.stringify({ version: '3.0.0' })) }, path.join(claude, 'settings.json'));
    assert.deepEqual(await note(systemd), [{ check: 'noSchedule', level: 'note', title: D.noSchedule, action: D.noScheduleDo }]);
    // macOS and Windows always have one: nothing is asked
    const none = { exec: () => assert.fail('nothing to ask') };
    assert.deepEqual(await note({ io: { platform: 'darwin' }, deps: none }), [{ check: 'noSchedule', level: 'note', title: D.noSchedule, action: D.noScheduleDo }]);
    for (const [fails, reason] of [['--version', en.setup.noSystemctl], ['show-environment', en.setup.noUserManager]]) {
        assert.deepEqual(await note({ deps: { exec: failing(fails!) } }), [{ check: 'noSchedule', reason, level: 'note', title: D.noSchedule, action: fill(D.noSchedulerDo, { reason }) }]);
    }
    // each systemctl call waits at most 5 s; one stopped there tells nothing, and the note stays as it is
    for (const hangs of ['--version', 'show-environment']) {
        const timeouts: (number | undefined)[] = [];
        const exec = (_: string, args: string[], __?: string, opts?: { timeout?: number }) => {
            timeouts.push(opts?.timeout);
            return args.includes(hangs) ? { status: null, stdout: '', stderr: 'spawnSync systemctl ETIMEDOUT', timedOut: true as const } : { status: 0, stdout: '', stderr: '' };
        };
        assert.deepEqual(await note({ deps: { exec } }), [{ check: 'noSchedule', level: 'note', title: D.noSchedule, action: D.noScheduleDo }], hangs);
        assert.ok(timeouts.length && timeouts.every((ms) => ms === 5000), hangs);
    }
    // before setup, nothing
    assert.deepEqual((await doctor(world(), systemd)).json, []);
});

test('doctor names the group of this computer after its system', async () => {
    const claude = claudeDir({});
    const w = world({ claude: [claude] });
    installHook({ node: process.execPath, script: path.join(w.home, 'gone', 'cli.js') }, path.join(claude, 'settings.json'));
    // Windows has its schedule in Task Scheduler: none here
    const exec = () => ({ status: 1, stdout: '', stderr: '' });
    for (const [platform, name] of [['win32', 'This PC'], ['darwin', 'This Mac'], ['linux', 'This computer']] as const)
        assert.equal((await cli(w, ['doctor'], { io: { platform }, deps: { exec } })).out.split('\n')[2], name);
});

test('doctor in a terminal does not heal a broken hook, which any other command there would', async () => {
    const claude = claudeDir({});
    const settings = path.join(claude, 'settings.json');
    const gone = path.join(tempDir(), 'gone', 'cli.js');
    installHook({ node: process.execPath, script: gone }, settings);
    const w = world({ claude: [claude] });
    // an installed package, which healing points the hook at
    const opts: CliOptions = {
        io: { interactive: true },
        deps: { self: { node: process.execPath, script: path.join(w.home, 'lib', 'node_modules', '@ugurcandede', 'cc-cost', 'dist', 'cli.js') } },
    };
    const before = text(settings);
    assert.deepEqual((await doctor(w, opts)).json.map(({ group, level, title, action, ...f }) => f), [{ check: 'missing', runs: 'hook', file: settings, path: fwd(gone) }]);
    assert.equal(text(settings), before);
    await cli(w, ['status'], opts); // not --quiet: the schedule's and the hook's runs never heal
    assert.notEqual(text(settings), before);
});

test('doctor and status never trip on a date that is not one: a header\'s update written by hand, an empty one, a backup folder not named by a day', async () => {
    const data = await data20('hand', claudeDir({ 'a.jsonl': [call('1', { sessionId: 'h' })] }));
    await data20('blank', claudeDir({ 'b.jsonl': [call('2', { sessionId: 'b' })] }), data);
    for (const [machine, updated] of [['hand', 'garbage'], ['blank', '']]) {
        const header = path.join(data, 'machines', `${machine}.json`);
        fs.writeFileSync(header, JSON.stringify({ ...JSON.parse(text(header)), updated }));
    }
    fs.mkdirSync(path.join(data, 'backup', 'not-a-date'), { recursive: true });
    fs.writeFileSync(path.join(data, 'backup', 'not-a-date', 'x.json'), 'x');
    const w = world({ data, config: UTC });
    const { lines } = await doctor(w);
    assert.deepEqual(lines.filter((l) => l.startsWith('  ')), [
        '  ! blank — still in the 2.0 form', `      → ${fill(D.oldFormDo, { machine: 'blank' })}`,
        '  ! hand — still in the 2.0 form, last update garbage', `      → ${fill(D.oldFormDo, { machine: 'hand' })}`,
        '  i backup/ keeps the 2.0 files from the conversion (not-a-date, 1 KB)', `      → ${D.backupDo}`,
    ]);
    const status = await cli(w, ['status']);
    assert.equal(status.code, 0);
    assert.ok(status.out.includes('blank: updated – · ') && status.out.includes('hand: updated garbage · '), status.out);
});

test('doctor: a 2.0 installed globally by npm outside nvm is uninstalled with npm as it is', async () => {
    const w = world();
    const pkg = path.join(w.home, 'lib', 'node_modules', '@ugurcandede', 'cc-cost');
    schedule(w, { node: process.execPath, script: script(JSON.stringify({ version: '2.0.0' }), pkg) });
    const { lines } = await doctor(w);
    assert.deepEqual(lines.slice(4), [`      ${path.join('~', 'lib', 'node_modules', '@ugurcandede', 'cc-cost')}`, '      → cc-cost setup, then npm uninstall -g @ugurcandede/cc-cost (the 2.0 copy)']);
});
