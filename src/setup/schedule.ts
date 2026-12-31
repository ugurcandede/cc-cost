// The daily schedule: launchd on macOS, a systemd user timer on Linux, Task Scheduler on Windows.
// The platform, home folder, environment, user id and process runner are passed in, so every platform's
// branch runs under test on any system with a fake `exec`.
import fs from 'node:fs';
import path from 'node:path';
import type { Env } from '../cli/config.ts';
import { fill, type Dict } from '../i18n/index.ts';

export const SCHEDULE_TIME = '10:23';
const [HOUR, MINUTE] = SCHEDULE_TIME.split(':').map(Number) as [number, number];

// How the scheduler and the hook start cc-cost: this node binary and this script, resolved.
export interface Runner {
    node: string;
    script: string;
}

export interface ExecResult {
    status: number | null; // null: the command could not be started, or was stopped at its timeout
    stdout: string;
    stderr: string;
    timedOut?: true; // stopped at its timeout
}
// Runs a command to its end, or with `timeout` (ms) until then: spawnSync in a real run, a fake in tests. With
// `inherit`, the command writes to the terminal itself (stdout and stderr then come back empty).
export type Exec = (cmd: string, args: string[], input?: string, opts?: { inherit?: boolean; timeout?: number }) => ExecResult;

// How long a probe waits: systemctl can hang on a user bus that does not answer, and schtasks on a busy Task Scheduler
export const PROBE_TIMEOUT = 5000;

export interface System {
    platform: NodeJS.Platform;
    home: string;
    env: Env;
    uid: number; // launchd's gui/<uid> domain
    exec: Exec;
}

// The Windows task's name and the root of the launchd label and the systemd units. CC_COST_TASK lets tests
// and CI's smoke run use names of their own, so they never touch a real installation's.
export const taskName = (env: Env) => env.CC_COST_TASK || 'cc-cost';
const label = (task: string) => `com.${task}.sync`;

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const psUnquote = (s: string) => s.replace(/''/g, "'");
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const unxml = (s: string) => s.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
const powershell = (sys: System, script: string) =>
    sys.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]);

const launchdPlist = (sys: System) => path.join(sys.home, 'Library', 'LaunchAgents', `${label(taskName(sys.env))}.plist`);
const systemdDir = (sys: System) => path.join(sys.env.XDG_CONFIG_HOME || path.join(sys.home, '.config'), 'systemd', 'user');
const unit = (sys: System, kind: 'service' | 'timer') => `${taskName(sys.env)}.${kind}`;

export function plistFor(r: Runner, task: string): string {
    const args = [r.node, r.script, 'sync', '--quiet'].map((a) => `    <string>${xml(a)}</string>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label(task)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${HOUR}</integer>
    <key>Minute</key>
    <integer>${MINUTE}</integer>
  </dict>
</dict>
</plist>
`;
}

export function systemdUnits(r: Runner): { service: string; timer: string } {
    return {
        service: `[Unit]\nDescription=cc-cost sync\n\n[Service]\nType=oneshot\nExecStart="${r.node}" "${r.script}" sync --quiet\n`,
        // Persistent: a run missed while the machine was off happens at the next boot
        timer: `[Unit]\nDescription=Daily cc-cost sync\n\n[Timer]\nOnCalendar=*-*-* ${SCHEDULE_TIME}:00\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`,
    };
}

// PowerShell that registers the Windows task. The task starts a hidden PowerShell that runs node,
// so no console window flashes; StartWhenAvailable catches up on a run missed while powered off.
export function windowsTaskScript(r: Runner, task: string): string {
    const argument = `-NoProfile -WindowStyle Hidden -Command "& ${psQuote(r.node)} ${psQuote(r.script)} sync --quiet"`;
    return [
        `$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psQuote(argument)}`,
        `$t = New-ScheduledTaskTrigger -Daily -At '${SCHEDULE_TIME}'`,
        '$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15)',
        `Register-ScheduledTask -TaskName ${psQuote(task)} -Action $a -Trigger $t -Settings $s -Description 'cc-cost daily sync' -Force | Out-Null`,
    ].join('\n');
}

// PowerShell that prints the task's action arguments, base64 of their UTF-8 bytes: plain ASCII on the pipe,
// so a path with non-ASCII letters survives the console code page
export const windowsQueryScript = (task: string) =>
    `$t = Get-ScheduledTask -TaskName ${psQuote(task)} -ErrorAction Stop\n[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t.Actions[0].Arguments))`;

export interface ScheduleResult {
    ok: boolean;
    what: string; // human-readable location of the schedule, or the error
}

export function installSchedule(sys: System, r: Runner, t: Dict): ScheduleResult {
    const task = taskName(sys.env);
    if (sys.platform === 'win32') {
        const res = powershell(sys, windowsTaskScript(r, task));
        return res.status === 0 ? { ok: true, what: `${fill(t.setup.taskScheduler, { task })}, ${SCHEDULE_TIME}` } : { ok: false, what: (res.stderr || res.stdout).trim() };
    }
    if (sys.platform === 'darwin') {
        const plist = launchdPlist(sys);
        fs.mkdirSync(path.dirname(plist), { recursive: true });
        fs.writeFileSync(plist, plistFor(r, task));
        const domain = `gui/${sys.uid}`;
        sys.exec('launchctl', ['bootout', `${domain}/${label(task)}`]); // not loaded yet is fine
        const res = sys.exec('launchctl', ['bootstrap', domain, plist]);
        if (res.status === 0) return { ok: true, what: `${plist}, ${SCHEDULE_TIME}` };
        fs.rmSync(plist, { force: true }); // a plist left behind would read as installed
        return { ok: false, what: res.stderr.trim() };
    }
    const units = systemdUnits(r), dir = systemdDir(sys);
    if (sys.exec('systemctl', ['--user', '--version']).status !== 0) return { ok: false, what: t.setup.noSystemctl };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, unit(sys, 'service')), units.service);
    fs.writeFileSync(path.join(dir, unit(sys, 'timer')), units.timer);
    sys.exec('systemctl', ['--user', 'daemon-reload']);
    const res = sys.exec('systemctl', ['--user', 'enable', '--now', unit(sys, 'timer')]);
    if (res.status === 0) return { ok: true, what: `${path.join(dir, unit(sys, 'timer'))}, ${SCHEDULE_TIME}` };
    // e.g. no user session bus; unit files left behind would read as installed
    for (const kind of ['timer', 'service'] as const) fs.rmSync(path.join(dir, unit(sys, kind)), { force: true });
    return { ok: false, what: res.stderr.trim() };
}

// Why this computer has no scheduler setup could use, or nothing when it has one: elsewhere than on Windows and macOS,
// systemd's user manager, which `systemctl --user show-environment` asks without changing anything
// A call that does not end within PROBE_TIMEOUT tells nothing: no reason is given.
export function schedulerMissing(sys: System, t: Dict): string | undefined {
    if (sys.platform === 'win32' || sys.platform === 'darwin') return undefined;
    const ask = (what: string) => sys.exec('systemctl', ['--user', what], undefined, { timeout: PROBE_TIMEOUT });
    const version = ask('--version');
    if (version.timedOut) return undefined;
    if (version.status !== 0) return t.setup.noSystemctl;
    const manager = ask('show-environment');
    return manager.timedOut || manager.status === 0 ? undefined : t.setup.noUserManager;
}

// Whether a schedule is there; undefined when Task Scheduler did not say within PROBE_TIMEOUT (unknown, never absent)
export function scheduleInstalled(sys: System): boolean | undefined {
    if (sys.platform === 'win32') {
        const r = sys.exec('schtasks', ['/Query', '/TN', taskName(sys.env)], undefined, { timeout: PROBE_TIMEOUT });
        return r.timedOut ? undefined : r.status === 0;
    }
    if (sys.platform === 'darwin') return fs.existsSync(launchdPlist(sys));
    return fs.existsSync(path.join(systemdDir(sys), unit(sys, 'timer')));
}

// The location removed, or undefined when there was no schedule. One that could not be checked in time is deleted
// all the same, and said removed when the delete worked.
export function removeSchedule(sys: System, t: Dict): string | undefined {
    const there = scheduleInstalled(sys);
    if (there === false) return undefined;
    const task = taskName(sys.env);
    if (sys.platform === 'win32') {
        const r = sys.exec('schtasks', ['/Delete', '/TN', task, '/F']);
        return there || r.status === 0 ? fill(t.setup.taskScheduler, { task }) : undefined;
    }
    if (sys.platform === 'darwin') {
        sys.exec('launchctl', ['bootout', `gui/${sys.uid}/${label(task)}`]);
        fs.rmSync(launchdPlist(sys), { force: true });
        return launchdPlist(sys);
    }
    sys.exec('systemctl', ['--user', 'disable', '--now', unit(sys, 'timer')]);
    for (const kind of ['timer', 'service'] as const) fs.rmSync(path.join(systemdDir(sys), unit(sys, kind)), { force: true });
    sys.exec('systemctl', ['--user', 'daemon-reload']);
    return path.join(systemdDir(sys), unit(sys, 'timer'));
}

const readOr = (file: string) => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return ''; // no schedule
    }
};
const runnerOf = (m: RegExpMatchArray | null, unquote: (s: string) => string): Runner | undefined =>
    m ? { node: unquote(m[1]!), script: unquote(m[2]!) } : undefined;

// The node and script an installed schedule starts; undefined when there is none, or it is not one cc-cost wrote
export function scheduledRunner(sys: System): Runner | undefined {
    if (sys.platform === 'win32') {
        const res = powershell(sys, windowsQueryScript(taskName(sys.env)));
        if (res.status !== 0) return undefined;
        return runnerOf(Buffer.from(res.stdout.trim(), 'base64').toString('utf8').match(/& '((?:[^']|'')*)' '((?:[^']|'')*)'/), psUnquote);
    }
    if (sys.platform === 'darwin') {
        return runnerOf(readOr(launchdPlist(sys)).match(/<array>\s*<string>([^<]*)<\/string>\s*<string>([^<]*)<\/string>/), unxml);
    }
    return runnerOf(readOr(path.join(systemdDir(sys), unit(sys, 'service'))).match(/^ExecStart="([^"]*)" "([^"]*)"/m), (s) => s);
}
