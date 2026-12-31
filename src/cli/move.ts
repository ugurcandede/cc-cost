// A new place for the data (`config set remote|syncDir`, setup, the settings menu): this machine's own files are copied
// from the store in use to the new one before the config names it, and read back there. The old store keeps its copy.
import { ArchiveError, INDEX, headerPath, pricesPath } from '../archive/files.ts';
import { checkId } from '../archive/identity.ts';
import { loadOwn, whole } from '../archive/load.ts';
import { indexText, merge, snapshotFiles } from '../archive/merge.ts';
import { fill } from '../i18n/index.ts';
import { SshError, type Runner } from '../store/ssh.ts';
import type { Store } from '../store/store.ts';
import { say, UsageError } from './commands/reports.ts';
import { saveConfig, type Config } from './config.ts';
import { RemoteError, resolveSettings, samePlace, storeFor, storePlace as placeOf, type Context, type Settings } from './context.ts';
import { finishRename, lockFresh, message, safeFromOf, sshMessage, withLock } from './data.ts';

// A server's failure in its own words, the config left as it was
async function reach<T>(ctx: Context, s: Settings, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (e) {
        if (e instanceof SshError) throw new UsageError(fill(ctx.t.move.unreachable, { reason: sshMessage(e, s.remote!, ctx.t) }));
        // a server in the config that does not parse (typed into the file by hand) cannot be read either
        if (e instanceof RemoteError) throw new UsageError(fill(ctx.t.move.unreachable, { reason: message(e, ctx) }));
        throw e;
    }
}

// `next` saved. When it moves the data elsewhere (the place saved in the config, against the one saved before), this
// machine's header, months and prices file are written there first and read back: merged by the archive's rule with
// what that store already holds of this machine (same id; another id is refused). Under rename.lock, after a rename
// that was cut off is finished. With `noMove` nothing is copied. Refused (an old store that cannot be read, another
// run) leaves the config as it was.
export async function moveStore(ctx: Context, next: Config, opts: { runner?: Runner; noMove?: boolean } = {}): Promise<void> {
    const M = ctx.t.move;
    const save = (c: Config) => saveConfig(ctx.paths.configFile, c);
    // the places saved, before and after; a folder the environment names for every run stays on both sides
    const { env, platform } = ctx.io;
    const from = resolveSettings({}, ctx.config, env, platform);
    const to = resolveSettings({}, next, env, platform);
    const machine = ctx.config.machine;
    if (samePlace(from, to, platform) || !machine) return save(next);
    const where = { from: placeOf(from), to: placeOf(to), machine };
    if (opts.noMove) {
        save(next);
        return say(ctx, fill(M.noMove, where));
    }
    if (lockFresh(ctx, 'sync')) throw new UsageError(ctx.t.syncRunning);
    const busy = () => {
        throw new UsageError(ctx.t.renameBusy);
    };
    await withLock(ctx, 'rename', busy, async () => {
        const old = await reach(ctx, from, async () => storeFor(from, opts.runner));
        await reach(ctx, from, () => finishRename(ctx, old));
        // the rename just finished named this machine anew
        const { renaming: _, ...rest } = { ...next, machine: ctx.config.machine };
        const name = rest.machine!;
        const named = { ...where, machine: name };
        const files = await reach(ctx, from, () => old.read({ own: name }));
        const ours = whole(loadOwn(files, name));
        const prices = files.get(pricesPath(name));
        if (!ours && prices === undefined) {
            save(rest);
            return say(ctx, fill(M.nothing, named));
        }
        const store: Store = storeFor(to, opts.runner);
        const theirs = await reach(ctx, to, () => store.read({ own: name }));
        const held = whole(loadOwn(theirs, name));
        checkId(held, ctx.config.machineId!);
        let snap = ours;
        if (ours && held) {
            // the newer as the scan, the older as what is stored: a day the newer has replaces the older's inside the cleanup
            // window (a 2.0 header without a date is the older)
            const [older, newer] = (ours.updated ?? '') > (held.updated ?? '') ? [held, ours] : [ours, held];
            // both sides' accounts, the newer's notes winning one by one; the logins of both (merge joins them)
            const accounts = Object.fromEntries([...new Set([...Object.keys(older.accounts ?? {}), ...Object.keys(newer.accounts ?? {})])]
                .map((ac) => [ac, { ...older.accounts?.[ac], ...newer.accounts?.[ac] }]));
            const { unassigned, plan, logins, timezone } = newer;
            snap = merge(older, newer, safeFromOf(ctx), { machine: name, id: ctx.config.machineId!, timezone, accounts, unassigned, plan, logins, now: ctx.io.now() });
        }
        const out = snap ? snapshotFiles(snap, theirs) : new Map<string, string>();
        if (prices !== undefined && !theirs.has(pricesPath(name))) out.set(pricesPath(name), prices);
        const index = indexText(new Map([...theirs, ...out]));
        if (index !== theirs.get(INDEX)) out.set(INDEX, index);
        await reach(ctx, to, () => store.write(out));
        const back = await reach(ctx, to, () => store.read({ own: name }));
        for (const [file, text] of out) if (back.get(file) !== text) throw new ArchiveError('readback', { file });
        save(rest);
        say(ctx, fill(M.moved, { ...named, n: [...out.keys()].filter((f) => f !== INDEX).length }));
        say(ctx, fill(from.remote ? M.keptRemote : M.keptFolder, { ...named, header: headerPath(name) }));
    });
}
