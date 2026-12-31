// `cc-cost config`: in a terminal the settings menu, else the settings printed; or one changed with
// `config set <key> <value>`. Printing reads no store.
// A new name for a machine that has data is a rename: its files move under the new name.
import path from 'node:path';
import { ArchiveError, validMachine } from '../../archive/files.ts';
import { loadOwn } from '../../archive/load.ts';
import { fold, renameMachine } from '../../archive/manage.ts';
import { PLANS } from '../../core/plans.ts';
import { fill, LANGS } from '../../i18n/index.ts';
import { parseDirs } from '../../scan/folders.ts';
import { settingsMenu, wizard, type WizardDeps } from '../../setup/wizard.ts';
import { remoteProblem } from '../../store/remote.ts';
import { analyticsState } from '../analytics.ts';
import { CONFIG_KEYS, homeDir, saveConfig, type Config } from '../config.ts';
import { settingsJson, type Context } from '../context.ts';
import { finishRename, lockFresh, withLock } from '../data.ts';
import { moveStore } from '../move.ts';
import { say, UsageError } from './reports.ts';

// The exit code. The menu's `reload` makes the context again from the saved config.
export async function config(ctx: Context, deps: WizardDeps, reload: () => Context): Promise<number> {
    const { t, io, args } = ctx;
    if (args[1] !== 'set') {
        if (io.interactive && !ctx.flags.json) {
            await settingsMenu(wizard(ctx, deps, reload), rename);
            return 0;
        }
        say(ctx, fill(t.configFile, { file: ctx.paths.configFile }));
        say(ctx, JSON.stringify({ ...settingsJson(ctx.settings), languages: Object.keys(LANGS) }, null, 2));
        return 0;
    }
    const [, , key = '', value = ''] = args;
    if (!(CONFIG_KEYS as readonly string[]).includes(key)) throw new UsageError(fill(t.configUnknownKey, { key, keys: CONFIG_KEYS.join(', ') }));
    const C = t.configCheck;
    const next: Config = { ...ctx.config };
    switch (key as (typeof CONFIG_KEYS)[number]) {
        case 'lang':
            if (!Object.hasOwn(LANGS, value)) throw new UsageError(fill(C.lang, { value, list: Object.keys(LANGS).join(', ') }));
            next.lang = value;
            break;
        case 'plan':
            if (!Object.hasOwn(PLANS, value)) throw new UsageError(fill(C.plan, { value, list: Object.keys(PLANS).join(', ') }));
            next.plan = value;
            break;
        case 'timezone':
            try {
                new Intl.DateTimeFormat('en', { timeZone: value });
            } catch {
                throw new UsageError(fill(C.timezone, { value }));
            }
            next.timezone = value;
            break;
        case 'remote': {
            const problem = value ? remoteProblem(value) : undefined;
            if (problem) throw new UsageError(fill(problem === 'port' ? t.setup.remotePort : t.setup.remoteInvalid, { remote: value }));
            next.remote = value;
            break;
        }
        case 'machine':
            if (!validMachine(value)) throw new UsageError(fill(C.machine, { value }));
            return shown(ctx, key, await rename(ctx, value));
        case 'anonymizeProjects':
            if (value !== 'true' && value !== 'false') throw new UsageError(fill(C.anonymizeProjects, { value, list: 'true, false' }));
            next.anonymizeProjects = value === 'true';
            break;
        case 'syncDir':
            if (!value) throw new UsageError(C.syncDir);
            next.syncDir = path.resolve(value);
            break;
        case 'claudeDirs':
            next.claudeDirs = parseDirs(value, homeDir(io.env, io.platform));
            break;
        case 'reportPort': {
            const port = Number(value);
            if (!/^\d+$/.test(value) || port < 1 || port > 65535) throw new UsageError(fill(C.reportPort, { value }));
            next.reportPort = port;
            break;
        }
        case 'analytics':
            if (value !== 'true' && value !== 'false') throw new UsageError(fill(C.analytics, { value, list: 'true, false' }));
            next.analytics = value === 'true';
            break;
        case 'reportToken':
            // never shown here: a new one is made, and shown, by the next report --keep
            if (value) throw new UsageError(C.reportToken);
            delete next.reportToken;
            saveConfig(ctx.paths.configFile, next);
            say(ctx, t.reportTokenReset);
            return 0;
    }
    // a new place for the data takes this machine's data with it
    await moveStore(ctx, next, { runner: deps.runner, noMove: ctx.flags['no-move'] });
    shown(ctx, key, next);
    // turned on, but CI or DO_NOT_TRACK still keeps it off
    const { reason } = analyticsState({ io, flags: ctx.flags, config: next });
    if (key === 'analytics' && (reason === 'ci' || reason === 'dnt')) say(ctx, fill(t.analytics.stillOff, { reason: t.analytics.why[reason] }));
    return 0;
}

const shown = (ctx: Context, key: string, saved: Config) => {
    say(ctx, fill(ctx.t.configSet, { key, value: String((saved as Record<string, unknown>)[key]) }));
    return 0;
};

// A name a header in either form holds, in any letter case or Unicode form, but this machine's `own`: another machine's
const taken = (files: Map<string, string>, to: string, own?: string) =>
    [...files.keys()].some((f) => {
        const n = /^machines\/([^/]+)\.(?:cc-cost|json)$/.exec(f)?.[1];
        return n !== undefined && n !== own && fold(n) === fold(to);
    });

// This machine named `to`, and the config saved. With data under the old name, its files are renamed first, under
// rename.lock (a sync waits for it), with a `renaming` marker in the config while it runs: a rename cut off is finished
// by the next sync, or by the next rename before its own; one whose name was taken meanwhile is dropped, and this
// rename starts from the old name. One refused (the name taken, or its data gone meanwhile) leaves the config as it was.
// A name another machine's header holds is refused, also when there is nothing to move. One rename at a time.
async function rename(ctx: Context, to: string): Promise<Config> {
    const file = ctx.paths.configFile;
    const named = (c: Config) => {
        const saved = { ...c, machine: to };
        saveConfig(file, saved);
        return saved;
    };
    if (lockFresh(ctx, 'rename')) throw new UsageError(ctx.t.renameBusy);
    const { machine, renaming } = ctx.config;
    if (!renaming && (!machine || machine === to)) {
        // Nothing to move: no name yet, or the same one, whose own header is its own
        if (taken(await ctx.store.read({ own: machine ?? to }), to, machine)) throw new ArchiveError('exists', { machine: to });
        return named(ctx.config);
    }
    if (lockFresh(ctx, 'sync')) throw new UsageError(ctx.t.syncRunning);
    const busy = () => {
        throw new UsageError(ctx.t.renameBusy);
    };
    return withLock(ctx, 'rename', busy, async () => {
        try {
            await finishRename(ctx);
        } catch (e) {
            if (!(e instanceof ArchiveError && e.kind === 'exists')) throw e;
            const { renaming: blocked, ...rest } = ctx.config;
            ctx.config = { ...rest, machine: blocked!.from };
            ctx.settings.machine = blocked!.from;
        }
        const before = ctx.config;
        const from = before.machine!; // set: by the config, or by the rename just finished
        if (from === to) return named(before);
        const files = await ctx.store.read({ own: from });
        if (!loadOwn(files, from).snap) {
            if (taken(files, to)) {
                saveConfig(file, before);
                throw new ArchiveError('exists', { machine: to });
            }
            return named(before);
        }
        saveConfig(file, { ...before, renaming: { from, to } });
        try {
            await renameMachine(ctx.store, from, to);
        } catch (e) {
            if (e instanceof ArchiveError && (e.kind === 'exists' || e.kind === 'unknown')) saveConfig(file, before);
            throw e;
        }
        return named(before);
    });
}
