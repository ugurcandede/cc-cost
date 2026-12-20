// The Claude Code SessionEnd hook that syncs when a session ends, in each account's settings.json.
import fs from 'node:fs';
import path from 'node:path';
import type { Env } from '../cli/config.ts';
import type { Runner } from './schedule.ts';

interface HookCommand {
    type: string;
    command?: string;
    timeout?: number;
}
interface HookEntry {
    matcher?: string;
    hooks?: HookCommand[];
}
interface ClaudeSettings {
    hooks?: Record<string, HookEntry[]>;
    [key: string]: unknown;
}

// Every account gets the hook, so a session of any of them triggers a sync
export const claudeSettingsFiles = (dirs: string[], env: Env, home: string) =>
    (dirs.length ? dirs : [env.CLAUDE_CONFIG_DIR?.split(',')[0] ?? path.join(home, '.claude')]).map((d) => path.join(d, 'settings.json'));

// Forward slashes work in every shell Claude Code may run hooks with, Git Bash included. --from-hook tells this sync from
// the scheduled one: it never sends the statistics.
export const hookCommand = (r: Runner) => [r.node, r.script].map((p) => `"${p.replace(/\\/g, '/')}"`).join(' ') + ' sync --quiet --from-hook';
// Ours: a sync naming cc-cost (2.0's, or an install under a cc-cost folder), or the command hookCommand writes for this
// package's script wherever it lives, a checkout in a folder of any name included. A script of that shape that is
// there belongs to another tool unless the package.json nearest to it is ours; one that is gone is ours, so a moved
// install is healed. A hook whose script is gone fails with node's missing-module error at every session end;
// taking it as ours replaces that broken entry with a working one, and lets `setup --remove` clean up after a deleted
// checkout. 2.0 wrote the command without --from-hook.
const SHAPE = /^"[^"]*" "([^"]*\/(?:dist\/cli\.js|src\/cli\/bin\.ts))" sync --quiet(?: --from-hook)?$/;
const NAME = '@ugurcandede/cc-cost';
function packageName(script: string): unknown {
    let dir = path.dirname(script);
    while (!fs.existsSync(path.join(dir, 'package.json'))) {
        if (path.dirname(dir) === dir) return undefined;
        dir = path.dirname(dir);
    }
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name; // throws on null too
    } catch {
        return undefined;
    }
}
const ourScript = (script: string) => !fs.existsSync(script) || packageName(script) === NAME;
const isOurs = ({ command = '' }: HookCommand) => {
    if (!/\bsync --quiet\b/.test(command)) return false;
    if (/cc-cost/.test(command)) return true;
    const m = SHAPE.exec(command);
    return !!m && ourScript(m[1]!);
};

function readSettings(file: string): ClaudeSettings {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}
function writeSettings(file: string, s: ClaudeSettings) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // one-time copy of the user's file before we first change it
    if (fs.existsSync(file) && !fs.existsSync(file + '.cc-cost.bak')) fs.copyFileSync(file, file + '.cc-cost.bak');
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
}
const ourHook = (s: ClaudeSettings) => (s.hooks?.SessionEnd ?? []).flatMap((e) => e.hooks ?? []).find(isOurs);

export function hookInstalled(file: string): boolean {
    return !!ourHook(readSettings(file));
}

// Adds the SessionEnd hook, or updates its command if cc-cost moved; more than one of ours (an older version added
// one on every setup) become the first. Returns false if it was already current.
export function installHook(r: Runner, file: string): boolean {
    const s = readSettings(file);
    const entries = ((s.hooks ??= {}).SessionEnd ??= []);
    const command = hookCommand(r);
    const [ours, ...extra] = entries.flatMap((e) => e.hooks ?? []).filter(isOurs);
    if (ours?.command === command && !extra.length) return false;
    if (ours) {
        ours.command = command;
        s.hooks.SessionEnd = entries.flatMap((e) => {
            if (!e.hooks?.some((h) => extra.includes(h))) return [e];
            const hooks = e.hooks.filter((h) => !extra.includes(h));
            return hooks.length ? [{ ...e, hooks }] : [];
        });
    }
    // Synchronous with a short timeout: a sync takes about a second, and a background hook
    // may be killed when Claude Code exits.
    else entries.push({ hooks: [{ type: 'command', command, timeout: 60 }] });
    writeSettings(file, s);
    return true;
}

export function removeHook(file: string): boolean {
    if (!hookInstalled(file)) return false;
    const s = readSettings(file);
    const kept = s.hooks!.SessionEnd!
        .map((e) => ({ ...e, hooks: e.hooks?.filter((h) => !isOurs(h)) }))
        .filter((e) => e.hooks?.length);
    if (kept.length) s.hooks!.SessionEnd = kept;
    else delete s.hooks!.SessionEnd;
    if (!Object.keys(s.hooks!).length) delete s.hooks;
    writeSettings(file, s);
    return true;
}

// The node and script the installed hook starts (with forward slashes, as written); undefined when there is
// no hook, the settings do not parse or have a shape it does not know, or the command is not one cc-cost wrote.
// heal runs it before every command in a terminal, so it never throws.
export function hookRunner(file: string): Runner | undefined {
    try {
        const m = ourHook(readSettings(file))?.command!.match(/^"([^"]*)" "([^"]*)"/);
        return m ? { node: m[1]!, script: m[2]! } : undefined;
    } catch {
        return undefined; // Claude Code reports a broken settings.json itself
    }
}
