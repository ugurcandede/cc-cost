// The Claude Code SessionEnd hook that syncs when a session ends, in each account's settings.json.
import fs from 'node:fs';
import path from 'node:path';
import type { Env } from '../cli/config.ts';
import type { Runner } from './schedule.ts';

interface HookCommand {
    type: string;
    command?: string;
    shell?: string;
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

// Claude Code runs a hook's command with sh, with Git Bash on Windows, or with PowerShell where it finds no Git Bash
// (code.claude.com/docs/en/hooks). A quoted program followed by arguments does not parse in PowerShell, so there the
// hook is written as a call (&) and says its shell. Git Bash is looked for where Claude Code looks: the path
// CLAUDE_CODE_GIT_BASH_PATH gives, bash.exe beside a git.exe on the PATH (Git\bin, or Git\cmd's ..\bin), then Git for
// Windows' own folder.
export type Shell = 'bash' | 'powershell';
export function hookShell(platform: string, env: Env): Shell {
    if (platform !== 'win32') return 'bash';
    const dirs = (env.PATH ?? env.Path ?? '').split(';').filter((d) => d && fs.existsSync(path.join(d, 'git.exe')));
    const bash = [env.CLAUDE_CODE_GIT_BASH_PATH, ...dirs.flatMap((d) => [path.join(d, 'bash.exe'), path.join(d, '..', 'bin', 'bash.exe')]),
        env.ProgramFiles && path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe')];
    return bash.some((f) => f && fs.existsSync(f)) ? 'bash' : 'powershell';
}
// Forward slashes work in every shell Claude Code may run hooks with. Each path is single-quoted, so nothing in it ($, `,
// ", \) is expanded: a ' in it is '\'' for sh, '' for PowerShell. --from-hook tells this sync from the scheduled one:
// it never sends the statistics.
const quote = (p: string, shell: Shell) => `'${p.replace(/\\/g, '/').replaceAll("'", shell === 'powershell' ? "''" : "'\\''")}'`;
export const hookCommand = (r: Runner, shell: Shell = 'bash') =>
    (shell === 'powershell' ? '& ' : '') + [r.node, r.script].map((p) => quote(p, shell)).join(' ') + ' sync --quiet --from-hook';
// The node and script of a command in any form cc-cost has written: double-quoted (2.0, and 3.0 before single quotes)
// or single-quoted, for sh or, after "& ", for PowerShell; then what follows them
const WORD = { bash: `"[^"]*"|'(?:[^']|'\\\\'')*'`, powershell: `"[^"]*"|'(?:[^']|'')*'` };
const FORMS = (['bash', 'powershell'] as const).map((shell) => {
    const w = WORD[shell];
    return { shell, re: new RegExp(`^${shell === 'powershell' ? '& ' : ''}(${w}) (${w}) (sync --quiet.*)$`) };
});
const unquote = (word: string, shell: Shell) =>
    word.startsWith('"') ? word.slice(1, -1) : word.slice(1, -1).replaceAll(shell === 'powershell' ? "''" : "'\\''", "'");
function parse(command: string): { node: string; script: string; rest: string } | undefined {
    for (const { shell, re } of FORMS) {
        const m = re.exec(command);
        if (m) return { node: unquote(m[1]!, shell), script: unquote(m[2]!, shell), rest: m[3]! };
    }
    return undefined;
}
// Ours: a sync naming cc-cost (2.0's, or an install under a cc-cost folder), or the command hookCommand writes for this
// package's script wherever it lives, a checkout in a folder of any name included. A script of that shape that is
// there belongs to another tool unless the package.json nearest to it is ours; one that is gone is ours, so a moved
// install is healed. A hook whose script is gone fails with node's missing-module error at every session end;
// taking it as ours replaces that broken entry with a working one, and lets `setup --remove` clean up after a deleted
// checkout. 2.0 wrote the command without --from-hook, and only in sh's form.
const shaped = (command: string) => {
    const c = parse(command);
    return c && /\/(?:dist\/cli\.js|src\/cli\/bin\.ts)$/.test(c.script) && /^sync --quiet(?: --from-hook)?$/.test(c.rest) ? c.script : undefined;
};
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
    const script = shaped(command);
    return !!script && ourScript(script);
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

// Adds the SessionEnd hook, or updates its command if cc-cost moved or the shell it runs in changed; more than one of
// ours (an older version added one on every setup) become the first. Returns false if it was already current.
export function installHook(r: Runner, file: string, shell: Shell = 'bash'): boolean {
    const s = readSettings(file);
    const entries = ((s.hooks ??= {}).SessionEnd ??= []);
    const command = hookCommand(r, shell);
    const [ours, ...extra] = entries.flatMap((e) => e.hooks ?? []).filter(isOurs);
    if (ours?.command === command && (ours.shell ?? 'bash') === shell && !extra.length) return false;
    if (ours) {
        ours.command = command;
        if (shell === 'powershell') ours.shell = shell;
        else delete ours.shell;
        s.hooks.SessionEnd = entries.flatMap((e) => {
            if (!e.hooks?.some((h) => extra.includes(h))) return [e];
            const hooks = e.hooks.filter((h) => !extra.includes(h));
            return hooks.length ? [{ ...e, hooks }] : [];
        });
    }
    // Synchronous with a short timeout: a sync takes about a second, and a background hook
    // may be killed when Claude Code exits.
    else entries.push({ hooks: [{ type: 'command', command, ...(shell === 'powershell' && { shell }), timeout: 60 }] });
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
        const c = parse(ourHook(readSettings(file))?.command ?? '');
        return c && { node: c.node, script: c.script };
    } catch {
        return undefined; // Claude Code reports a broken settings.json itself
    }
}
