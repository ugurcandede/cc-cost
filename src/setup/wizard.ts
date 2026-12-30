// The questions `setup` and `config` ask in a terminal. Each question prints a bold heading above its
// menu or text box and, once answered, leaves that heading with a ✓ and the answer in its place.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArchiveError, hostMachine, validMachine } from '../archive/files.ts';
import { loadArchive, loadOwn, whole } from '../archive/load.ts';
import { UsageError } from '../cli/commands/reports.ts';
import { namedAccounts, planText, type NamedAccount } from '../cli/accounts.ts';
import { homeDir, type Config } from '../cli/config.ts';
import { resolveSettings, sshHint, storeFor, type Context, type Settings } from '../cli/context.ts';
import { message } from '../cli/data.ts';
import { moveStore } from '../cli/move.ts';
import { beta } from '../cli/format.ts';
import { installMethod } from '../cli/update.ts';
import { isBetaPlan, PLAN_NAMES, PLANS } from '../core/plans.ts';
import { fill, LANGS, texts, type Dict } from '../i18n/index.ts';
import { claudeDirs } from '../scan/folders.ts';
import { parseRemote, remoteProblem, sshArgs } from '../store/remote.ts';
import { spawnRunner, SshError, type Runner as SshRunner } from '../store/ssh.ts';
import { dataFolderIn, syncFolders, type SyncFolder } from './folders.ts';
import { claudeSettingsFiles, hookInstalled, hookShell, installHook, removeHook } from './hook.ts';
import { Cancelled, checklist, input, select, track, type Choice, type Tty } from './prompt.ts';
import { installSchedule, removeSchedule, SCHEDULE_TIME, scheduleInstalled, type Exec, type Runner, type System } from './schedule.ts';

export interface Wizard {
    ctx: Context; // made again from the config after every save: its settings, texts and store follow it
    t: Dict; // the texts the questions are in: the language chosen, once it is
    reload(): Context;
    tty: Tty;
    sys: System; // the scheduler's
    self: Runner; // this copy, which the schedule and the hook start
    ssh: SshRunner;
    hostname: string;
    home: string;
}

export interface WizardDeps {
    self: Runner;
    exec: Exec;
    uid: number;
    runner?: SshRunner;
    hostname?: () => string;
}

export function wizard(ctx: Context, deps: WizardDeps, reload: () => Context): Wizard {
    const { io } = ctx;
    const home = homeDir(io.env, io.platform);
    return {
        ctx, t: ctx.t, reload, home, self: deps.self, ssh: deps.runner ?? spawnRunner(), hostname: (deps.hostname ?? os.hostname)(),
        tty: { input: io.input, output: io.output, paint: ctx.paint },
        sys: { platform: io.platform, home, env: io.env, uid: deps.uid, exec: deps.exec },
    };
}

type Files = Map<string, string>;

const out = (w: Wizard, text: string) => {
    if (!w.ctx.flags.quiet) w.ctx.io.out(text);
};
const paint = (w: Wizard, style: Parameters<Context['paint']>[0], text: string) => w.ctx.paint(style, text);

// The config written, this machine's data moved with it to a new place, and the run going on with it
async function save(w: Wizard, next: Config) {
    await moveStore(w.ctx, next, { runner: w.ssh, noMove: w.ctx.flags['no-move'] });
    w.ctx = w.reload();
    w.t = w.ctx.t;
}

const validTimezone = (tz: string) => {
    try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
};

// A path under the home folder as ~/…
function tilde(w: Wizard, p: string): string {
    const rel = path.relative(path.resolve(w.home), p);
    return !rel ? '~' : rel.startsWith('..') || path.isAbsolute(rel) ? p : path.join('~', rel);
}

// Claude Code folders on this machine: every ~/.claude* and the XDG one with a projects folder
function findClaudeDirs(w: Wizard): string[] {
    const env = w.ctx.io.env;
    let inHome: string[] = [];
    try {
        inHome = fs.readdirSync(w.home).filter((n) => n.startsWith('.claude')).map((n) => path.join(w.home, n));
    } catch {
        // no home folder: nothing in it
    }
    return [...inHome, path.join(env.XDG_CONFIG_HOME || path.join(w.home, '.config'), 'claude')].filter((d) => fs.existsSync(path.join(d, 'projects')));
}

const foundClaudeDirs = (w: Wizard, configured?: string[]) =>
    [...new Set([...claudeDirs(configured, w.ctx.io.env, w.home), ...findClaudeDirs(w)])];

// ---------- the building blocks

function answered(w: Wizard, head: string, answer: string) {
    out(w, `${head}  ${paint(w, 'green', '✓')} ${answer}`);
}

async function choose<T>(w: Wizard, head: string, intro: string[], choices: Choice<T>[], initial: number): Promise<Choice<T>> {
    out(w, '');
    const c = await select(w.tty, [head, ...intro.map((l) => paint(w, 'dim', l))], w.t.setup.keys, choices, initial);
    answered(w, head, c.label);
    return c;
}

export async function confirm(w: Wizard, head: string, intro: string[] = [], initial = true): Promise<boolean> {
    const S = w.t.setup;
    return (await choose(w, head, intro, [{ label: S.yes, value: true }, { label: S.no, value: false }], initial ? 0 : 1)).value;
}

// Free text with a default: Enter keeps the current value, and check() returns a complaint or nothing
async function askText(w: Wizard, head: string, intro: string[], question: string, current: string, check: (v: string) => string | undefined) {
    const scratch = track(w.tty);
    let answer = current;
    try {
        out(w, '');
        out(w, head);
        for (const l of intro) out(w, paint(w, 'dim', l));
        for (;;) {
            const typed = await input(w.tty, question);
            if (!typed) break;
            const complaint = check(typed);
            if (!complaint) {
                answer = typed;
                break;
            }
            out(w, paint(w, 'yellow', complaint));
        }
    } finally {
        scratch.erase();
    }
    out(w, '');
    answered(w, head, answer);
    return answer;
}

// ---------- the questions

async function askLang(w: Wizard, head: string, current: string): Promise<string> {
    const codes = Object.keys(LANGS);
    return (await choose(w, head, [], codes.map((c) => ({ label: LANGS[c]!.langName, value: c })), Math.max(0, codes.indexOf(current)))).value;
}

async function askClaudeDirs(w: Wizard, head: string, found: string[], configured: string[]): Promise<string[]> {
    const S = w.t.setup;
    out(w, '');
    const picked = await checklist(w.tty, [head, paint(w, 'dim', S.claudeIntro)], S.checkKeys,
        found.map((d) => ({ label: tilde(w, d), value: d, on: configured.includes(d) })));
    answered(w, head, picked.map((c) => c.label).join(', '));
    return picked.map((c) => c.value);
}

// How the data location reads in a menu or summary
const whereText = (w: Wizard, c: Config) => (c.remote ? `SSH  ${c.remote}` : c.syncDir ? tilde(w, c.syncDir) : w.t.setup.thisMachine);

// Where the data goes: a synced folder, another folder, an SSH server or this machine only.
// Picking one clears the others, so the config never holds two places.
async function askWhere(w: Wizard, head: string, next: Config, folders: SyncFolder[]) {
    const S = w.t.setup;
    type Where = { kind: 'folder'; path: string } | { kind: 'remote'; remote: string } | { kind: 'other' | 'ssh' | 'local' };
    // Syncthing's config locations are not checked against a real install yet: beta
    const choices: Choice<Where>[] = folders.map((f) => ({
        label: f.name,
        detail: tilde(w, dataFolderIn(f.path)) + (f.name === 'Syncthing' ? '  ' + beta(w.ctx.paint) : ''),
        value: { kind: 'folder', path: dataFolderIn(f.path) },
    }));
    if (next.syncDir && !choices.some((c) => c.value.kind === 'folder' && c.value.path === next.syncDir))
        choices.unshift({ label: S.currentFolder, detail: tilde(w, next.syncDir), value: { kind: 'folder', path: next.syncDir } });
    if (next.remote) choices.unshift({ label: 'SSH', detail: next.remote, value: { kind: 'remote', remote: next.remote } });
    choices.push(
        { label: S.otherFolder, detail: S.otherFolderDetail, value: { kind: 'other' } },
        { label: S.sshServer, detail: S.sshServerDetail, value: { kind: 'ssh' } },
        { label: S.thisMachine, value: { kind: 'local' } },
    );
    // The current setting, else the first synced folder found, else this machine only
    let initial = choices.findIndex((c) => (c.value.kind === 'folder' && c.value.path === next.syncDir) || (c.value.kind === 'remote' && !next.syncDir));
    if (initial < 0) initial = folders.length ? 0 : choices.length - 1;
    const set = (where: { syncDir?: string; remote?: string }) => {
        delete next.syncDir;
        delete next.remote;
        Object.assign(next, where);
        answered(w, head, whereText(w, next));
    };
    out(w, '');
    for (;;) {
        const c = await select(w.tty, [head, paint(w, 'dim', S.whereIntro)], S.keys, choices, initial);
        const v = c.value;
        if (v.kind === 'folder') return set({ syncDir: v.path });
        if (v.kind === 'remote') return set({ remote: v.remote });
        if (v.kind === 'local') return set({});
        // The typed exchange stays under the question's heading and is wiped once it ends either way
        const scratch = track(w.tty);
        let answer: string | undefined;
        try {
            out(w, `${head}  ${paint(w, 'dim', '› ' + c.label)}`);
            answer = v.kind === 'other' ? await askFolder(w) : await askRemote(w);
        } finally {
            scratch.erase();
        }
        if (answer) return set(v.kind === 'other' ? { syncDir: answer } : { remote: answer });
        initial = choices.indexOf(c);
    }
}

// A full folder path; empty goes back to the menu. A relative answer is almost always a slip ("yes", "n").
async function askFolder(w: Wizard): Promise<string | undefined> {
    for (;;) {
        const answer = await input(w.tty, w.t.setup.askPath);
        if (!answer) return undefined;
        const dir = answer.replace(/^~(?=$|[\\/])/, w.home);
        if (path.isAbsolute(dir)) return path.resolve(dir);
        out(w, paint(w, 'yellow', fill(w.t.setup.notAPath, { answer })));
    }
}

// user@host:folder, tried at once; empty goes back to the menu
async function askRemote(w: Wizard): Promise<string | undefined> {
    const S = w.t.setup;
    for (;;) {
        const remote = await input(w.tty, S.askRemote);
        if (!remote) return undefined;
        const problem = remoteProblem(remote);
        if (problem) {
            out(w, paint(w, 'yellow', fill(problem === 'port' ? S.remotePort : S.remoteInvalid, { remote })));
            continue;
        }
        for (;;) {
            out(w, paint(w, 'dim', fill(S.connecting, { remote })));
            const res = await w.ssh([...sshArgs(parseRemote(remote)!), 'true']);
            if (res.status === 0) {
                out(w, paint(w, 'green', '✓ ') + fill(S.connected, { remote }));
                return remote;
            }
            const e = new SshError(res.status, res.stderr);
            out(w, paint(w, 'red', '✗ ') + fill(S.connectFailed, { reason: e.message }));
            const hint = sshHint(e, remote, w.t);
            if (hint) out(w, paint(w, 'dim', '  ' + hint));
            const then = await select(w.tty, [], S.keys, [
                { label: S.retry, value: 'retry' },
                { label: S.saveAnyway, value: 'save' },
                { label: S.back, value: 'back' },
            ]);
            if (then.value === 'save') return remote;
            if (then.value === 'back') break;
        }
    }
}

// ---------- accounts

type AccountChoice = NonNullable<Config['accounts']>[string];

// Every machine's files in the data the settings read, for the names accounts were given on other machines.
// A server that cannot be reached is said in a line, and read as empty.
async function archive(w: Wizard, settings: Settings): Promise<Files> {
    try {
        return await storeFor(settings, w.ssh).read('all');
    } catch (e) {
        if (!(e instanceof SshError)) throw e;
        const remote = settings.remote!; // only an SSH store throws one
        const hint = sshHint(e, remote, w.t);
        w.ctx.io.err(fill(w.t.remoteFailed, { remote, reason: e.message }) + (hint ? '\n  ' + hint : ''));
        return new Map();
    }
}

// The accounts behind the folders, named as given here, else in the archive's files, else by the folder
const accountsIn = (w: Wizard, dirs: string[], machine: string, files: Files): NamedAccount[] =>
    namedAccounts(dirs, machine, loadArchive(files).snaps, w.ctx.config.accounts);

// Days in this machine's own data without an account
const unassignedDays = (files: Files, machine: string) =>
    new Set((whole(loadOwn(files, machine))?.rows ?? []).filter((r) => !r.ac).map((r) => r.d)).size;

// Name, then plan. The plan found in the login is preselected; Team seats, sponsored ones and other
// prices are the user's to say, since the login does not tell.
async function askAccount(w: Wizard, head: string, a: NamedAccount, current: AccountChoice | undefined): Promise<AccountChoice> {
    const S = w.t.setup;
    const b = () => beta(w.ctx.paint);
    // A Team guess is beta, and so is what was found for a folder other than ~/.claude, whose login file
    // is expected inside it (not checked on a real setup yet)
    const unsure = isBetaPlan(a.plan) || path.resolve(a.dir) !== path.resolve(w.home, '.claude');
    const found = (a.plan ? PLAN_NAMES[a.plan]! : S.noPlanFound) + (unsure ? '  ' + b() : '');
    const name = await askText(w, head, [fill(S.accountIntro, { plan: found })], fill(S.askName, { current: a.name }), a.name, () => undefined);
    type Pick = { plan?: string; custom?: true };
    const choices: Choice<Pick>[] = [
        ...Object.keys(PLANS).map((p) => ({
            label: PLAN_NAMES[p]!,
            detail: fill(S.perMonth, { price: '$' + PLANS[p] }) + (isBetaPlan(p) ? '  ' + b() : '') + (p === a.plan ? '  ·  ' + S.detected : ''),
            value: { plan: p },
        })),
        { label: S.sponsored, detail: S.sponsoredDetail, value: { plan: 'free' } },
        { label: S.customPrice, detail: S.customPriceDetail, value: { custom: true } },
    ];
    const plan = current?.plan ?? a.plan;
    const initial = current?.price !== undefined ? choices.length - 1 : Math.max(0, choices.findIndex((c) => c.value.plan === plan));
    const planHead = paint(w, 'bold', fill(S.accountPlan, { name }));
    for (;;) {
        out(w, '');
        const c = await select(w.tty, [planHead], S.keys, choices, initial);
        if (!c.value.custom) {
            answered(w, planHead, c.label + (isBetaPlan(c.value.plan) ? '  ' + b() : ''));
            return { name, plan: c.value.plan };
        }
        // An own price keeps the plan it is a price of, for the label
        const scratch = track(w.tty);
        let price: number | undefined;
        try {
            out(w, `${planHead}  ${paint(w, 'dim', '› ' + c.label)}`);
            for (;;) {
                const typed = (await input(w.tty, S.askPrice)).replace(/^\$/, '').replace(',', '.');
                if (!typed) break;
                if (/^\d+(\.\d+)?$/.test(typed)) {
                    price = Number(typed);
                    break;
                }
                out(w, paint(w, 'yellow', fill(S.badPrice, { value: typed })));
            }
        } finally {
            scratch.erase();
        }
        if (price !== undefined) {
            const chosen = { name, plan, price };
            answered(w, planHead, planText(w.t, w.ctx.paint, chosen));
            return chosen;
        }
    }
}

// Rows synced before accounts were told apart: one of the accounts, or none ("(unknown)")
async function askUnassigned(w: Wizard, head: string, days: number, accounts: { id: string; name: string }[], current?: string) {
    const S = w.t.setup;
    const choices: Choice<string>[] = [
        ...accounts.map((a) => ({ label: a.name, value: a.id })),
        { label: S.keepUnknown, detail: S.keepUnknownDetail, value: '' },
    ];
    const at = choices.findIndex((c) => c.value === (current ?? ''));
    return (await choose(w, head, [fill(S.unassignedIntro, { n: days })], choices, at < 0 ? choices.length - 1 : at)).value || undefined;
}

// ---------- setup

export interface SetupFlags {
    lang?: string;
    syncDir?: string;
    schedule: boolean;
    hook: boolean;
}

// Asks the questions (only in a terminal) and saves; installs the schedule and hook. Nothing is saved when cancelled, or
// refused (the data cannot move to the new place).
export async function setup(w: Wizard, flags: SetupFlags): Promise<'saved' | 'cancelled' | 'refused'> {
    const { io } = w.ctx;
    const interactive = io.interactive;
    out(w, paint(w, 'bold', fill(w.t.setup.title, { version: w.ctx.pkg.version })));
    const next: Config = { ...w.ctx.config };
    const folders = syncFolders(io.platform, w.home, io.env);
    const foundClaude = foundClaudeDirs(w, next.claudeDirs);

    // [n/total] counts the questions this run asks. One account step per Claude folder found, corrected
    // once the folders are picked and the accounts behind them are known.
    let total = [!flags.lang, !flags.syncDir, foundClaude.length > 1, flags.schedule, flags.hook].filter(Boolean).length + Math.max(1, foundClaude.length);
    let step = 0;
    const heading = (title: string) => paint(w, 'bold', `[${++step}/${total}] ${title}`);

    let wantSchedule = flags.schedule;
    let wantHook = flags.hook;
    try {
        // Language first, so everything after it is in that language
        if (flags.lang) next.lang = flags.lang;
        else if (interactive) next.lang = await askLang(w, heading(w.t.setup.stepLang), next.lang ?? 'en');
        else next.lang ??= 'en';
        w.t = texts(next.lang);
        const S = w.t.setup;

        if (flags.syncDir) {
            next.syncDir = path.resolve(flags.syncDir);
            delete next.remote; // the flag names the place, as the question would
        } else if (interactive) await askWhere(w, heading(S.stepWhere), next, folders);
        // without questions: keep the current place, else the first synced folder found
        else if (!next.syncDir && !next.remote && folders[0]) next.syncDir = dataFolderIn(folders[0].path);

        if (foundClaude.length > 1) {
            const configured = next.claudeDirs?.length ? next.claudeDirs : foundClaude;
            next.claudeDirs = interactive ? await askClaudeDirs(w, heading(S.stepClaude), foundClaude, configured) : configured;
        }
        const dirs = claudeDirs(next.claudeDirs, io.env, w.home);

        if (interactive) {
            const machine = next.machine ?? hostMachine(w.hostname);
            const files = await archive(w, resolveSettings(w.ctx.flags, next, io.env, io.platform));
            const accounts = accountsIn(w, dirs, machine, files);
            const days = accounts.length ? unassignedDays(files, machine) : 0;
            total += accounts.length - Math.max(1, foundClaude.length) + (days ? 1 : 0);
            next.accounts = { ...next.accounts };
            for (const a of accounts) next.accounts[a.id] = await askAccount(w, heading(fill(S.stepAccount, { folder: tilde(w, a.dir) })), a, next.accounts[a.id]);
            if (days) {
                const owner = await askUnassigned(w, heading(S.stepUnassigned), days, accounts.map((a) => ({ id: a.id, name: next.accounts![a.id]!.name! })), next.unassigned);
                if (owner) next.unassigned = owner;
                else delete next.unassigned;
            }
        }

        // Hook files depend on the Claude folders just chosen
        const hookFiles = claudeSettingsFiles(dirs, io.env, w.home);
        if (wantSchedule && interactive) wantSchedule = await confirm(w, heading(fill(S.stepSchedule, { time: SCHEDULE_TIME })), [S.scheduleIntro]);
        if (wantHook && interactive) wantHook = await confirm(w, heading(S.stepHook), [fill(S.hookIntro, { file: hookFiles.map((f) => tilde(w, f)).join(', ') })]);

        out(w, '');
        next.setup = true;
        // a new place the data cannot move to: said as in the menu, nothing saved or installed
        if (!(await refusable(w, () => save(w, next)))) return 'refused';
        out(w, paint(w, 'green', '✓ ') + fill(S.saved, { file: w.ctx.paths.configFile }));
        if ((wantSchedule || wantHook) && installMethod(w.self.script) === 'ephemeral') out(w, S.npx);
        else {
            if (wantSchedule) {
                const r = installSchedule(w.sys, w.self, w.t);
                out(w, r.ok ? paint(w, 'green', '✓ ') + fill(S.scheduled, { what: r.what }) : paint(w, 'red', '✗ ') + fill(S.scheduleFailed, { reason: r.what }));
            }
            if (wantHook) for (const file of hookFiles) {
                const had = hookInstalled(file);
                out(w, paint(w, 'green', '✓ ') + fill(installHook(w.self, file, hookShell(w.sys.platform, w.sys.env)) ? (had ? S.hookUpdated : S.hookAdded) : S.hookKept, { file }));
            }
        }
        return 'saved';
    } catch (e) {
        if (!(e instanceof Cancelled)) throw e;
        if (!w.ctx.flags.quiet) w.ctx.io.err('\n' + w.t.setup.cancelled);
        return 'cancelled';
    }
}

// setup --remove: shows what it will take away and asks first in a terminal
export async function removeAutomation(w: Wizard) {
    const S = w.t.setup;
    const hooks = claudeSettingsFiles(w.ctx.settings.claudeDirs, w.ctx.io.env, w.home).filter(hookInstalled);
    // one Task Scheduler did not confirm in time is removed too
    const schedule = scheduleInstalled(w.sys) !== false;
    if (!schedule && !hooks.length) return out(w, S.nothingToRemove);
    if (w.ctx.io.interactive) {
        const items = [...(schedule ? [S.scheduleItem] : []), ...hooks.map((f) => fill(S.hookItem, { file: tilde(w, f) }))];
        try {
            if (!(await confirm(w, paint(w, 'bold', S.removeTitle), items.map((i) => '· ' + i)))) return out(w, S.keptAll);
        } catch (e) {
            if (!(e instanceof Cancelled)) throw e;
            return out(w, S.keptAll);
        }
    }
    for (const what of [removeSchedule(w.sys, w.t), ...hooks.filter(removeHook)]) if (what) out(w, paint(w, 'green', '✓ ') + fill(S.removed, { what }));
}

// ---------- cc-cost config in a terminal: pick a setting, answer its question, saved at once

// The machine renamed and the config saved, as `config set machine` does
export type Rename = (ctx: Context, to: string) => Promise<Config>;

export async function settingsMenu(w: Wizard, rename: Rename) {
    // The data folder's files, read again only when the data moves elsewhere
    let read: { where: string; files: Files } | undefined;
    const files = async () => {
        const where = w.ctx.settings.remote ?? w.ctx.settings.dataDir!;
        if (read?.where !== where) read = { where, files: await archive(w, w.ctx.settings) };
        return read.files;
    };
    let at = 0;
    for (;;) {
        const { config, settings, t } = w.ctx;
        const M = t.settingsMenu;
        const S = t.setup;
        const machine = settings.machine ?? hostMachine(w.hostname);
        const items: Choice<string>[] = [
            { label: M.lang, detail: LANGS[settings.lang]?.langName ?? settings.lang, value: 'lang' },
            { label: M.where, detail: whereText(w, config), value: 'where' },
            { label: M.claude, detail: settings.claudeDirs.map((d) => tilde(w, d)).join(', ') || '–', value: 'claude' },
            { label: M.accounts, detail: accountsIn(w, settings.claudeDirs, machine, await files()).map((a) => a.name).join(', ') || '–', value: 'accounts' },
            { label: M.machine, detail: settings.machine ?? '–', value: 'machine' },
            { label: M.timezone, detail: settings.timezone, value: 'timezone' },
            { label: M.anonymize, detail: config.anonymizeProjects ? S.yes : S.no, value: 'anonymize' },
            { label: M.done, value: 'done' },
        ];
        let item: Choice<string>;
        try {
            out(w, '');
            item = await select(w.tty, [paint(w, 'bold', fill(M.title, { file: tilde(w, w.ctx.paths.configFile) }))], S.keys, items, at);
        } catch (e) {
            if (e instanceof Cancelled) return;
            throw e;
        }
        if (item.value === 'done') return;
        at = items.indexOf(item);
        const head = paint(w, 'bold', item.label);
        const next: Config = { ...config };
        try {
            if (item.value === 'lang') next.lang = await askLang(w, head, settings.lang);
            else if (item.value === 'where') await askWhere(w, head, next, syncFolders(w.ctx.io.platform, w.home, w.ctx.io.env));
            else if (item.value === 'claude') next.claudeDirs = await askClaudeDirs(w, head, foundClaudeDirs(w, next.claudeDirs), settings.claudeDirs);
            else if (item.value === 'accounts') {
                if (!(await editAccounts(w, head, next, machine, await files()))) continue;
            } else if (item.value === 'machine') {
                const name = await askText(w, head, [M.machineNote], fill(M.askMachine, { current: settings.machine ?? '–' }), settings.machine ?? '',
                    (n) => (validMachine(n) ? undefined : fill(t.configCheck.machine, { value: n })));
                if (name && name !== settings.machine) await renamed(w, rename, name);
                continue;
            } else if (item.value === 'timezone')
                next.timezone = await askText(w, head, [], fill(M.askTimezone, { current: settings.timezone }), settings.timezone,
                    (tz) => (validTimezone(tz) ? undefined : fill(M.badTimezone, { tz })));
            else next.anonymizeProjects = await confirm(w, head, [M.anonymizeIntro], !!config.anonymizeProjects);
        } catch (e) {
            if (!(e instanceof Cancelled)) throw e;
            continue;
        }
        await refusable(w, () => save(w, next));
    }
}

// A change refused (another run, the name taken, the server down) is said, and the caller goes on; false when refused
async function refusable(w: Wizard, change: () => Promise<unknown>): Promise<boolean> {
    try {
        await change();
        return true;
    } catch (e) {
        if (e instanceof UsageError) out(w, paint(w, 'yellow', e.message));
        else if (e instanceof ArchiveError || e instanceof SshError) out(w, paint(w, 'yellow', message(e, w.ctx)));
        else throw e;
        return false;
    }
}

async function renamed(w: Wizard, rename: Rename, to: string) {
    await refusable(w, () => rename(w.ctx, to));
    w.ctx = w.reload();
    w.t = w.ctx.t;
}

// A list of the accounts and the rows without one; pick one, answer, and the change lands in `next`.
// Returns false when the user went back without picking.
async function editAccounts(w: Wizard, head: string, next: Config, machine: string, files: Files): Promise<boolean> {
    const { t, config, settings } = w.ctx;
    const M = t.settingsMenu;
    const accounts = accountsIn(w, settings.claudeDirs, machine, files);
    const days = unassignedDays(files, machine);
    const given = (a: NamedAccount) => config.accounts?.[a.id] ?? { plan: a.plan };
    out(w, '');
    const pick = await select(w.tty, [head], t.setup.keys, [
        ...accounts.map((a) => ({ label: a.name, detail: planText(w.t, w.ctx.paint, given(a)) + '  ' + tilde(w, a.dir), value: a.id })),
        ...(days ? [{ label: M.unassigned, detail: accounts.find((a) => a.id === config.unassigned)?.name ?? t.setup.keepUnknown, value: '' }] : []),
        { label: M.back, value: 'back' },
    ]);
    if (pick.value === 'back') return false;
    next.accounts = { ...next.accounts };
    if (pick.value) next.accounts[pick.value] = await askAccount(w, paint(w, 'bold', pick.label), accounts.find((a) => a.id === pick.value)!, next.accounts[pick.value]);
    else {
        const owner = await askUnassigned(w, paint(w, 'bold', M.unassigned), days, accounts, next.unassigned);
        if (owner) next.unassigned = owner;
        else delete next.unassigned;
    }
    return true;
}
