import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { claudeSettingsFiles, hookCommand, hookInstalled, hookRunner, hookShell, installHook, removeHook } from '../../src/setup/hook.ts';
import { tempDir } from '../tmp.ts';

const runner = { node: 'C:\\Program Files\\nodejs\\node.exe', script: "C:\\Users\\o'brien\\cc-cost\\dist\\cli.js" };
const settingsFile = () => path.join(tempDir('cc-cost-claude-'), 'settings.json');
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('hook: added next to existing hooks, idempotent, removed cleanly', () => {
    const file = settingsFile();
    const other = { hooks: [{ type: 'command', command: 'echo bye' }] };
    const start = JSON.stringify({ model: 'opus', hooks: { SessionEnd: [other] } });
    fs.writeFileSync(file, start);

    assert.equal(hookInstalled(file), false);
    assert.equal(installHook(runner, file), true);
    assert.equal(installHook(runner, file), false, 'second install changes nothing');
    assert.ok(hookInstalled(file));
    const s = read(file);
    assert.equal(s.model, 'opus');
    assert.deepEqual(s.hooks.SessionEnd, [other, { hooks: [{ type: 'command', command: hookCommand(runner), timeout: 60 }] }]);
    assert.equal(fs.readFileSync(file + '.cc-cost.bak', 'utf8'), start, 'the original file is backed up once');

    assert.equal(removeHook(file), true);
    assert.deepEqual(read(file), { model: 'opus', hooks: { SessionEnd: [other] } });
    assert.equal(removeHook(file), false);
    assert.equal(fs.readFileSync(file + '.cc-cost.bak', 'utf8'), start, 'the backup is never overwritten');
});

test('hook: into a missing file, and removed with the hooks key it made', () => {
    const file = path.join(tempDir('cc-cost-claude-'), 'new', 'settings.json');
    assert.equal(hookInstalled(file), false);
    assert.equal(removeHook(file), false);
    assert.equal(installHook(runner, file), true);
    assert.equal(fs.existsSync(file + '.cc-cost.bak'), false, 'nothing to back up');
    assert.equal(removeHook(file), true);
    assert.deepEqual(read(file), {});
});

test('hook: removing ours keeps other events and our entry\'s other hooks', () => {
    const file = settingsFile();
    const ours = { type: 'command', command: hookCommand(runner) };
    const theirs = { type: 'command', command: 'echo bye' };
    const prompt = { type: 'prompt' }; // no command at all
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [theirs] }], SessionEnd: [{ hooks: [prompt] }, { matcher: '', hooks: [ours, theirs] }, { matcher: 'x' }] } }));
    assert.ok(hookInstalled(file));
    removeHook(file);
    assert.deepEqual(read(file), { hooks: { Stop: [{ hooks: [theirs] }], SessionEnd: [{ hooks: [prompt] }, { matcher: '', hooks: [theirs] }] } });
});

test('hook: a moved install updates the command instead of adding a second hook', () => {
    const file = settingsFile();
    installHook(runner, file);
    assert.equal(installHook({ ...runner, script: 'D:\\tools\\cc-cost\\dist\\cli.js' }, file), true);
    const hooks = read(file).hooks.SessionEnd;
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].hooks[0].command, "'C:/Program Files/nodejs/node.exe' 'D:/tools/cc-cost/dist/cli.js' sync --quiet --from-hook");
});

test('hook: a checkout or install in a folder not named cc-cost is ours too; installing twice leaves one', () => {
    for (const script of ['/home/me/work/tool/src/cli/bin.ts', 'D:\\apps\\x\\dist\\cli.js']) {
        const file = settingsFile();
        const r = { node: '/usr/bin/node', script };
        assert.equal(installHook(r, file), true, script);
        assert.ok(hookInstalled(file), script);
        assert.deepEqual(hookRunner(file), { node: '/usr/bin/node', script: script.replace(/\\/g, '/') }, script);
        assert.equal(installHook(r, file), false, script);
        assert.equal(read(file).hooks.SessionEnd.length, 1, script);
        assert.equal(removeHook(file), true, script);
        assert.deepEqual(read(file), {}, script);
    }
    // another tool's sync of the same flags is not ours
    const file = settingsFile();
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: '"/usr/bin/node" "/opt/other/main.js" sync --quiet' }] }] } }));
    assert.equal(hookInstalled(file), false);
});

// A script that is there, under a folder with a package.json of the given content (none: no package.json at all)
function installed(pkg: string | undefined, script = 'dist/cli.js') {
    const dir = path.join(tempDir('tool-'), 'tool'); // no "cc-cost" in the path: that alone makes a hook ours
    const file = path.join(dir, ...script.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    if (pkg !== undefined) fs.writeFileSync(path.join(dir, 'package.json'), pkg);
    return file;
}
const settingsWith = (command: string) => {
    const file = settingsFile();
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command, timeout: 60 }] }] } }));
    return file;
};

test('hook: a script of our shape that is there is ours only when its nearest package.json is ours', () => {
    for (const script of ['dist/cli.js', 'src/cli/bin.ts']) {
        const ours = installed(JSON.stringify({ name: '@ugurcandede/cc-cost' }), script);
        const file = settingsWith(hookCommand({ node: '/usr/bin/node', script: ours }));
        assert.ok(hookInstalled(file), script);
        assert.equal(installHook({ node: '/usr/bin/node', script: '/elsewhere/dist/cli.js' }, file), true, script);
        assert.equal(read(file).hooks.SessionEnd.length, 1, 'moved: the one hook follows');
        assert.equal(removeHook(file), true, script);
    }
    // another tool's: never rewritten, never removed
    for (const pkg of [JSON.stringify({ name: 'other-tool' }), '{ not json', 'null', undefined]) {
        const foreign = hookCommand({ node: '/usr/bin/node', script: installed(pkg) });
        const file = settingsWith(foreign);
        assert.equal(hookInstalled(file), false, String(pkg));
        assert.equal(hookRunner(file), undefined, String(pkg));
        assert.equal(installHook({ node: '/usr/bin/node', script: '/repo/dist/cli.js' }, file), true, String(pkg));
        assert.deepEqual(read(file).hooks.SessionEnd.map((e: { hooks: { command: string }[] }) => e.hooks[0]!.command),
            [foreign, "'/usr/bin/node' '/repo/dist/cli.js' sync --quiet --from-hook"], String(pkg));
        assert.equal(removeHook(file), true);
        assert.deepEqual(read(file).hooks.SessionEnd.map((e: { hooks: { command: string }[] }) => e.hooks[0]!.command), [foreign], String(pkg));
    }
    // 2.0's form stays ours
    assert.ok(hookInstalled(settingsWith('node ~/cc-cost/cc-cost.mjs sync --quiet')));
});

test('hook: duplicates an older setup left become one, other hooks kept', () => {
    const file = settingsFile();
    const old = (dir: string) => ({ type: 'command', command: `"/usr/bin/node" "${dir}/src/cli/bin.ts" sync --quiet`, timeout: 60 });
    const theirs = { type: 'command', command: 'echo bye' };
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [
        { hooks: [old('/repo')] }, { matcher: 'x' }, { hooks: [old('/repo')] }, { hooks: [theirs, old('/work')] },
    ] } }));
    const r = { node: '/usr/bin/node', script: '/repo/src/cli/bin.ts' };
    assert.equal(installHook(r, file), true);
    assert.deepEqual(read(file).hooks.SessionEnd, [{ hooks: [{ ...old('/repo'), command: hookCommand(r) }] }, { matcher: 'x' }, { hooks: [theirs] }]);
    assert.equal(installHook(r, file), false);
    // a moved copy: the one left is pointed at it
    assert.equal(installHook({ ...r, script: '/elsewhere/dist/cli.js' }, file), true);
    assert.equal(read(file).hooks.SessionEnd[0].hooks[0].command, "'/usr/bin/node' '/elsewhere/dist/cli.js' sync --quiet --from-hook");
});

test('hook command: single-quoted, forward slashes, --from-hook last', () => {
    assert.equal(hookCommand(runner), `'C:/Program Files/nodejs/node.exe' 'C:/Users/o'\\''brien/cc-cost/dist/cli.js' sync --quiet --from-hook`);
    assert.equal(hookCommand(runner, 'powershell'), `& 'C:/Program Files/nodejs/node.exe' 'C:/Users/o''brien/cc-cost/dist/cli.js' sync --quiet --from-hook`);
});

test('hook: the command written before --from-hook and the one with it are both ours, in a checkout not named cc-cost too', () => {
    for (const script of ['/home/me/work/tool/src/cli/bin.ts', '/home/me/work/tool/dist/cli.js']) {
        const r = { node: '/usr/bin/node', script };
        for (const command of [`"/usr/bin/node" "${script}" sync --quiet`, hookCommand(r)]) {
            const file = settingsWith(command);
            assert.ok(hookInstalled(file), command);
            assert.deepEqual(hookRunner(file), r, command);
            // the old form is brought up to date, the new one left as it is
            assert.equal(installHook(r, file), command !== hookCommand(r), command);
            assert.deepEqual(read(file).hooks.SessionEnd, [{ hooks: [{ type: 'command', command: hookCommand(r), timeout: 60 }] }], command);
            assert.equal(removeHook(file), true, command);
            assert.deepEqual(read(file), {}, command);
        }
    }
    // the flag after anything else is not our shape
    assert.equal(hookInstalled(settingsWith('"/usr/bin/node" "/opt/other/main.js" sync --quiet --from-hook')), false);
    assert.equal(hookInstalled(settingsWith('"/usr/bin/node" "/opt/x/dist/cli.js" sync --quiet --from-hook --x')), false);
});

test('hookRunner: the paths the hook starts, as written; none without one of ours', () => {
    const file = settingsFile();
    assert.equal(hookRunner(file), undefined, 'no file');
    installHook(runner, file);
    assert.deepEqual(hookRunner(file), { node: 'C:/Program Files/nodejs/node.exe', script: "C:/Users/o'brien/cc-cost/dist/cli.js" });
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
    assert.equal(hookRunner(file), undefined, 'only other hooks');
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'node ~/cc-cost/cc-cost.mjs sync --quiet' }] }] } }));
    assert.equal(hookRunner(file), undefined, 'ours, in a form cc-cost 2 never wrote');
    fs.writeFileSync(file, '{ not json');
    assert.equal(hookRunner(file), undefined, 'settings that do not parse');
});

test('hookRunner: settings of a shape it does not know read as no hook, never as an error', () => {
    const file = settingsFile();
    const ours = { type: 'command', command: hookCommand(runner) };
    for (const settings of [
        null, 'text', [], { hooks: null }, { hooks: { SessionEnd: 'x' } }, { hooks: { SessionEnd: [null] } }, { hooks: { SessionEnd: [{ matcher: '' }] } },
        { hooks: { SessionEnd: [{ hooks: 'x' }] } }, { hooks: { SessionEnd: [{ hooks: [null, ours] }] } }, { hooks: { SessionEnd: [{ hooks: [{ command: 5 }] }] } },
    ]) {
        fs.writeFileSync(file, JSON.stringify(settings));
        assert.equal(hookRunner(file), undefined, JSON.stringify(settings));
    }
});

test('claudeSettingsFiles: each folder, else CLAUDE_CONFIG_DIR\'s first, else ~/.claude', () => {
    const home = path.join('/', 'home', 'me');
    assert.deepEqual(claudeSettingsFiles(['/a', '/b'], { CLAUDE_CONFIG_DIR: '/c' }, home), [path.join('/a', 'settings.json'), path.join('/b', 'settings.json')]);
    assert.deepEqual(claudeSettingsFiles([], { CLAUDE_CONFIG_DIR: '/c,/d' }, home), [path.join('/c', 'settings.json')]);
    assert.deepEqual(claudeSettingsFiles([], {}, home), [path.join(home, '.claude', 'settings.json')]);
});

test('hookShell: sh off Windows; on Windows Git Bash where Claude Code finds it, else PowerShell', () => {
    const dir = tempDir('cc-cost-git-');
    const touch = (...parts: string[]) => {
        const p = path.join(dir, ...parts);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, '');
        return p;
    };
    const bash = touch('Git', 'bin', 'bash.exe');
    touch('Git', 'cmd', 'git.exe');
    touch('Git', 'bin', 'git.exe');
    touch('System32', 'bash.exe'); // WSL's, beside no git.exe
    touch('Other', 'git.exe'); // a git.exe with no bash.exe near it
    for (const platform of ['darwin', 'linux']) assert.equal(hookShell(platform, {}), 'bash', platform);
    const cases: [Record<string, string>, string][] = [
        [{}, 'powershell'],
        [{ CLAUDE_CODE_GIT_BASH_PATH: bash }, 'bash'],
        [{ CLAUDE_CODE_GIT_BASH_PATH: path.join(dir, 'gone.exe') }, 'powershell'],
        [{ PATH: path.join(dir, 'Git', 'cmd') }, 'bash'],
        [{ Path: `;${path.join(dir, 'Other')};;${path.join(dir, 'Git', 'bin')}` }, 'bash'],
        [{ PATH: `${path.join(dir, 'System32')};${path.join(dir, 'Other')}` }, 'powershell'],
        [{ ProgramFiles: dir }, 'bash'],
        [{ ProgramFiles: path.join(dir, 'System32') }, 'powershell'],
    ];
    for (const [env, shell] of cases) assert.equal(hookShell('win32', env), shell, JSON.stringify(env));
});

test("hook: PowerShell's form, a call with its shell said; ours in either form, replaced and never doubled when the shell changes", () => {
    const file = settingsFile();
    const other = { hooks: [{ type: 'command', command: 'echo bye' }] };
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [other] } }));
    const powershell = { type: 'command', command: "& 'C:/Program Files/nodejs/node.exe' 'C:/Users/o''brien/cc-cost/dist/cli.js' sync --quiet --from-hook", shell: 'powershell', timeout: 60 };
    assert.equal(installHook(runner, file, 'powershell'), true);
    assert.deepEqual(read(file).hooks.SessionEnd, [other, { hooks: [powershell] }]);
    assert.equal(installHook(runner, file, 'powershell'), false, 'already current');
    assert.ok(hookInstalled(file));
    assert.deepEqual(hookRunner(file), { node: 'C:/Program Files/nodejs/node.exe', script: "C:/Users/o'brien/cc-cost/dist/cli.js" });

    // Git Bash installed since: sh's form in its place
    assert.equal(installHook(runner, file), true);
    assert.deepEqual(read(file).hooks.SessionEnd, [other, { hooks: [{ type: 'command', command: hookCommand(runner), timeout: 60 }] }]);
    assert.equal(installHook(runner, file), false);
    // and back
    assert.equal(installHook(runner, file, 'powershell'), true);
    assert.deepEqual(read(file).hooks.SessionEnd, [other, { hooks: [powershell] }]);
    // a shell said as bash is sh's form
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: hookCommand(runner), shell: 'bash', timeout: 60 }] }] } }));
    assert.equal(installHook(runner, file), false);

    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [other, { hooks: [powershell] }] } }));
    assert.equal(removeHook(file), true);
    assert.deepEqual(read(file), { hooks: { SessionEnd: [other] } });
});

// $ and ` expand inside double quotes in sh and PowerShell, " and \ end or escape there; single quotes keep them all
const ODD = { node: "C:\\Users\\$x `y\\o'b \"q\" \\ $(id)\\node.exe", script: "D:\\a $HOME\\`date`\\it's\\cc-cost\\dist\\cli.js" };

test('hook: paths with $, `, \', " and spaces, in both forms: written whole, read back the same, replaced and never doubled', () => {
    const slashed = { node: ODD.node.replace(/\\/g, '/'), script: ODD.script.replace(/\\/g, '/') };
    assert.equal(hookCommand(ODD), `'C:/Users/$x \`y/o'\\''b "q" / $(id)/node.exe' 'D:/a $HOME/\`date\`/it'\\''s/cc-cost/dist/cli.js' sync --quiet --from-hook`);
    assert.equal(hookCommand(ODD, 'powershell'), `& 'C:/Users/$x \`y/o''b "q" / $(id)/node.exe' 'D:/a $HOME/\`date\`/it''s/cc-cost/dist/cli.js' sync --quiet --from-hook`);
    for (const [first, second] of [['bash', 'powershell'], ['powershell', 'bash']] as const) {
        const file = settingsFile();
        assert.equal(installHook(ODD, file, first), true);
        assert.ok(hookInstalled(file));
        assert.deepEqual(hookRunner(file), slashed, first);
        assert.equal(installHook(ODD, file, first), false, first);
        assert.equal(installHook(ODD, file, second), true, second);
        assert.deepEqual(hookRunner(file), slashed, second);
        assert.equal(read(file).hooks.SessionEnd.length, 1);
        assert.equal(read(file).hooks.SessionEnd[0].hooks[0].command, hookCommand(ODD, second));
    }
});

test('hook: the double-quoted forms written before (2.0, and 3.0 for sh and PowerShell) are still ours, and replaced', () => {
    for (const script of ['/home/me/cc-cost/dist/cli.js', '/home/me/work/tool/src/cli/bin.ts']) {
        const r = { node: '/usr/bin/node', script };
        for (const [command, shell] of [
            [`"/usr/bin/node" "${script}" sync --quiet`, 'bash'],
            [`"/usr/bin/node" "${script}" sync --quiet --from-hook`, 'bash'],
            [`& "/usr/bin/node" "${script}" sync --quiet --from-hook`, 'powershell'],
        ] as const) {
            const file = settingsWith(command);
            assert.ok(hookInstalled(file), command);
            assert.deepEqual(hookRunner(file), r, command);
            assert.equal(installHook(r, file, shell), true, command);
            assert.deepEqual(read(file).hooks.SessionEnd.map((e: { hooks: object[] }) => e.hooks.length), [1], command);
            assert.equal(read(file).hooks.SessionEnd[0].hooks[0].command, hookCommand(r, shell), command);
        }
    }
});

test('hook: sh runs the command written with the paths as they are', { skip: process.platform === 'win32' && 'no sh' }, () => {
    // (no backslash: written as / for Windows' paths)
    const dir = path.join(tempDir('cc-cost-odd-'), "a $HOME `date` it's \"q\" $(id)", 'cc-cost', 'dist');
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, 'cli.js');
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify([process.argv[1], ...process.argv.slice(2)]))');
    const r = spawnSync('sh', ['-c', hookCommand({ node: process.execPath, script })], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [script, 'sync', '--quiet', '--from-hook']);
});
