// What the daily schedule and each account's SessionEnd hook start, for doctor and status: whether it is still
// there, which cc-cost it is, and whether it is this installation.
import fs from 'node:fs';
import path from 'node:path';
import { claudeSettingsFiles, hookInstalled, hookRunner } from './hook.ts';
import { scheduledRunner, scheduleInstalled, type Runner, type System } from './schedule.ts';

// The first path of the runner that no longer exists
export const gone = (r: Runner | undefined) => (r ? [r.node, r.script].find((p) => !fs.existsSync(p)) : undefined);

// The folder holding the package.json nearest above the script, and the version in it (undefined when the file
// does not parse); no folder when there is none
function packageOf(script: string): { root?: string; version?: unknown } {
    let dir = script;
    do {
        dir = path.dirname(dir);
        const file = path.join(dir, 'package.json');
        if (fs.existsSync(file)) {
            try {
                return { root: dir, version: JSON.parse(fs.readFileSync(file, 'utf8')).version };
            } catch {
                return { root: dir };
            }
        }
    } while (path.dirname(dir) !== dir);
    return {};
}

// One path as another names it: links resolved where it exists, slashes one way (the hook writes forward slashes),
// and a Windows path in any case
const same = (a: string, b: string) => {
    const norm = (p: string) => {
        try {
            p = fs.realpathSync(p);
        } catch {
            // gone: compared as written
        }
        p = p.replace(/\\/g, '/');
        return /^[a-z]:\//i.test(p) ? p.toLowerCase() : p;
    };
    return norm(a) === norm(b);
};

export interface Installed {
    runs: 'schedule' | 'hook';
    file?: string; // the hook's settings.json
    installed: boolean | undefined; // by any version; undefined: the scheduler did not say in time
    runner?: Runner; // none when there is none, or it is not one cc-cost wrote
    gone?: string; // the runner's first path that no longer exists
    root?: string; // the package the script is in
    version?: unknown; // its version, as its package.json gives it
    self: boolean; // this installation: the script setup would write
}

// A settings.json that does not parse has no hook of ours: Claude Code reports it itself
export const hasHook = (file: string) => {
    try {
        return hookInstalled(file);
    } catch {
        return false;
    }
};

// The schedule, then the hook of each account
export function installed(sys: System, claudeDirs: string[], self: Runner): Installed[] {
    const one = (runs: Installed['runs'], on: boolean | undefined, runner: Runner | undefined, file?: string): Installed => ({
        runs,
        ...(file && { file }),
        installed: on,
        ...(runner && { runner, gone: gone(runner), ...packageOf(path.normalize(runner.script)) }),
        self: !!runner && same(runner.script, self.script),
    });
    const on = scheduleInstalled(sys);
    return [
        // no runner to read without a schedule: on Windows that read is a PowerShell run
        one('schedule', on, on ? scheduledRunner(sys) : undefined),
        ...claudeSettingsFiles(claudeDirs, sys.env, sys.home).map((file) => one('hook', hasHook(file), hookRunner(file), file)),
    ];
}

// The major version, or undefined when the version cannot be read (2.0's package.json may be gone or damaged)
export const major = (version: unknown) => {
    const m = /^(\d+)(?:\.|$)/.exec(String(version))?.[1];
    return m === undefined ? undefined : Number(m);
};
