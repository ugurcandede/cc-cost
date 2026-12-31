// This machine's sync and every machine's load, as the commands run them, and their errors in the user's words.
// The machine's name and id are frozen in the config on its first 3.0 sync; local locks keep a sync and a rename apart.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArchiveError, OVERRIDES, validMachine } from '../archive/files.ts';
import { checkId, chooseMachine, newMachineId } from '../archive/identity.ts';
import { loadArchive, loadOwn } from '../archive/load.ts';
import { renameMachine } from '../archive/manage.ts';
import { loadPrices, type PricesResult } from '../archive/prices.ts';
import { syncArchive } from '../archive/sync.ts';
import { localClock, priceRows } from '../core/aggregate.ts';
import { tierThresholds, type PriceTable } from '../core/pricing.ts';
import type { AccountMeta, Login, Snapshot } from '../core/types.ts';
import { fill } from '../i18n/index.ts';
import { detectAccount, folderAccountId, folderKey, folderOfKey } from '../scan/accounts.ts';
import { retentionDays } from '../scan/folders.ts';
import { scan, type ScanResult } from '../scan/scan.ts';
import { SshError } from '../store/ssh.ts';
import type { Store } from '../store/store.ts';
import { ConfigError, saveConfig, type Config } from './config.ts';
import { RemoteError, sshHint, type Context } from './context.ts';

type Lock = 'sync' | 'rename';
const LOCK_AGE = 10 * 60 * 1000;

export const lockFile = (ctx: Context, kind: Lock) => path.join(ctx.paths.configDir, `${kind}.lock`);

// A lock holds the time it was taken. One more than 10 minutes away from now was left by a run that was cut off.
export function lockFresh(ctx: Context, kind: Lock): boolean {
    let text;
    try {
        text = fs.readFileSync(lockFile(ctx, kind), 'utf8');
    } catch {
        return false;
    }
    return Math.abs(ctx.io.now().getTime() - Date.parse(text)) < LOCK_AGE;
}

// `run` with the lock held, or `busy` while another run holds a fresh one. The lock is created only if it is not there
// (two runs at once: one gets it); a stale one is replaced.
export async function withLock<T>(ctx: Context, kind: Lock, busy: () => T, run: () => Promise<T>): Promise<T> {
    const file = lockFile(ctx, kind);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (;;) {
        try {
            fs.writeFileSync(file, ctx.io.now().toISOString(), { flag: 'wx' });
            break;
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
        if (lockFresh(ctx, kind)) return busy();
        fs.rmSync(file, { force: true });
    }
    try {
        return await run();
    } finally {
        fs.rmSync(file, { force: true });
    }
}

// The config saved, and the run going on with it
function save(ctx: Context, config: Config) {
    saveConfig(ctx.paths.configFile, config);
    ctx.config = config;
    ctx.settings.machine = config.machine;
    ctx.settings.machineId = config.machineId;
}

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

// An account's header entry: what was detected or stored, with the user's name, plan and price laid over it
const account = (base: AccountMeta, given?: Omit<AccountMeta, 'folder'>): AccountMeta =>
    defined({ ...base, ...defined({ name: given?.name, plan: given?.plan, price: given?.price }) });

// Session -> account, for the sessions whose stored rows all name one account. Own keys only: a session id is any string.
function storedAccounts(own: Snapshot | undefined): Record<string, string> {
    const seen = new Map<string, Set<string | undefined>>();
    for (const r of own?.rows ?? []) if (typeof r.s === 'string' && r.s) seen.set(r.s, (seen.get(r.s) ?? new Set()).add(r.ac));
    const stored: Record<string, string> = Object.create(null);
    for (const [s, acs] of seen) {
        const [ac] = acs;
        if (acs.size === 1 && ac !== undefined) stored[s] = ac;
    }
    return stored;
}

// A rename that was cut off, finished and the config saved: `from` with nothing left means only the config was not saved,
// unless `to` holds another machine's data (a header with another id), which is never taken over. The next sync runs
// it, and so does the next rename before its own.
// `store`: where the rename runs, the run's store unless the caller names another.
export async function finishRename(ctx: Context, store?: Store) {
    const { renaming, ...rest } = ctx.config;
    if (!renaming) return;
    store ??= ctx.store;
    try {
        await renameMachine(store, renaming.from, renaming.to);
    } catch (e) {
        if (!(e instanceof ArchiveError && e.kind === 'unknown')) throw e;
        const theirs = loadOwn(await store.read({ own: renaming.to }), renaming.to).snap;
        if (theirs && theirs.id !== rest.machineId) throw new ArchiveError('exists', { machine: renaming.to });
    }
    save(ctx, { ...rest, machine: renaming.to });
}

// The first day whose transcripts must all still be on disk: Claude Code's cleanup window, in this machine's zone
export function safeFromOf(ctx: Context): string {
    const days = retentionDays(ctx.settings.claudeDirs);
    return localClock(ctx.settings.timezone)(new Date(ctx.io.now().getTime() - (days - 1) * 864e5).toISOString()).d;
}

export type SyncReport =
    | { skipped: Lock } // a rename, or another sync, running
    | { skipped?: undefined; machine: string; files: number; duplicates: number; written: string[]; removed: string[]; prices: PricesResult };

export interface SyncDeps {
    scan?: typeof scan;
    hostname?: () => string;
    fetch?: (url: string) => Promise<string>;
}

// A 2.0 installation taken over: a config without a machine id, holding more than `analytics` (which DO_NOT_TRACK or
// `config set analytics` alone may have written; the setup hint stays then)
const takenOver = (ctx: Context) => ctx.configExisted && !ctx.config.machineId && Object.keys(ctx.config).some((k) => k !== 'analytics');

// Nothing is read or written while a rename or another sync runs; the next sync catches up
export async function syncThisMachine(ctx: Context, deps: SyncDeps = {}): Promise<SyncReport> {
    if (lockFresh(ctx, 'rename')) return { skipped: 'rename' };
    return withLock(ctx, 'sync', () => ({ skipped: 'sync' as const }), () => sync(ctx, deps));
}

async function sync(ctx: Context, deps: SyncDeps): Promise<SyncReport> {
    const { store, settings, flags } = ctx;
    const scanDirs = deps.scan ?? scan;
    const dirs = settings.claudeDirs;
    const opts = { timezone: settings.timezone, anonymize: settings.anonymize };
    const now = ctx.io.now();
    // cc-cost 1.x's price cache, as 2.0 removed it
    fs.rmSync(path.join(ctx.paths.configDir, 'pricing-cache.json'), { force: true });

    await finishRename(ctx);

    // 2.0's name is kept; without one, the machine holding this machine's sessions, else the hostname. The id is the
    // one found with the name, else a new one: a stored header with another id stops the sync.
    const known = !!(ctx.config.machine && ctx.config.machineId);
    let machine = ctx.config.machine;
    let id = ctx.config.machineId;
    if (!machine) {
        const sessions = Object.keys((await scanDirs(dirs, { ...opts, thresholds: {} })).sessions);
        ({ machine, id } = await chooseMachine(store, sessions, (deps.hostname ?? os.hostname)()));
    }
    id ||= newMachineId();
    const files = await store.read({ own: machine });
    // A new identity is saved before the first write, once no header of that name has another id: a run cut off
    // after writing its header leaves a config that agrees with it. A refused name leaves the config as it was.
    if (!known) {
        checkId(loadOwn(files, machine).snap, id);
        save(ctx, { ...ctx.config, machine, machineId: id, ...(takenOver(ctx) && { setup: true as const }) });
    }

    const prices = await loadPrices(files, { machine, now, offline: flags.offline, fetch: deps.fetch });

    const accounts: Record<string, AccountMeta> = {};
    const folderAccount: Record<string, string> = {};
    const detected = dirs.map((dir) => detectAccount(dir, machine));
    for (const [i, a] of detected.entries()) {
        folderAccount[dirs[i]!] = a.id;
        accounts[a.id] = account({ plan: a.plan, folder: a.folder }, settings.accounts?.[a.id]);
    }
    const logins: Record<string, Login[]> = {};
    const safeFrom = safeFromOf(ctx);
    let scanned: ScanResult | undefined;
    const out = await syncArchive(store, {
        machine, id, timezone: settings.timezone, now, safeFrom, accounts, unassigned: settings.unassigned, plan: settings.plan, logins,
        configOverrides: ctx.config.pricing, carriesOverrides: prices.carry?.has(OVERRIDES),
        scan: async (own) => {
            // Each folder's login joins its history; a folder without one (an API key) starts none
            const before = own?.logins ?? {};
            const current = Object.fromEntries(detected
                .map((a, i) => [folderKey(dirs[i]!), a] as const)
                .filter(([key, a]) => a.id !== folderAccountId(machine, a.folder) || before[key]?.length)
                .map(([key, a]) => [key, a.id]));
            const history = { logins: before, current, since: own?.updated || undefined, now: now.toISOString() };
            scanned = await scanDirs(dirs, { ...opts, folderAccount, stored: storedAccounts(own), history, thresholds: tierThresholds(prices.table) });
            // The merge reads these objects after the scan
            Object.assign(logins, scanned.logins);
            // Accounts seen only in session-owner records or the login history (logged in here before)
            // (a history's folder named by the folder's name in its key)
            const seen = [...Object.entries(scanned.owners),
                ...Object.entries(scanned.logins).flatMap(([key, list]) => list.map((l) => [l.account, folderOfKey(key)] as const))];
            for (const [ac, folder] of seen)
                if (!Object.hasOwn(accounts, ac)) accounts[ac] = account(own?.accounts?.[ac] ?? { folder }, settings.accounts?.[ac]);
            return scanned;
        },
    });
    // After the sync: a name refused (another machine's id) leaves no file under it
    // and 2.0's prices, carried for the page
    const write = new Map([...(prices.carry ?? []), ...(prices.write ?? [])]);
    if (write.size) await store.write(write);
    return { machine, files: scanned!.files, duplicates: scanned!.duplicates, written: out.written, removed: out.removed, prices };
}

// Every machine's data, priced. A machine whose files do not load is a problem and left out; `files` is what was read.
export async function loadAll(ctx: Context, table: PriceTable) {
    const files = await ctx.store.read('all');
    const { snaps, old, problems } = loadArchive(files);
    return { ...priceRows(snaps, table), snaps, old, problems, files };
}
export type Loaded = Awaited<ReturnType<typeof loadAll>>;

// A server that failed, and what to check
export function sshMessage(error: SshError, remote: string, t: Context['t']): string {
    const hint = sshHint(error, remote, t);
    return fill(t.remoteFailed, { remote, reason: error.message }) + (hint ? '\n  ' + hint : '');
}

export function message(error: ArchiveError | SshError | ConfigError | RemoteError, ctx: Context): string {
    const { t } = ctx;
    if (error instanceof ConfigError) return fill(t.configInvalid, { file: error.file });
    if (error instanceof RemoteError) return fill(t.setup.remoteInvalid, { remote: error.remote });
    if (error instanceof SshError) return sshMessage(error, ctx.settings.remote!, t); // only an SSH store throws one
    // the archive names a file, or else a machine
    const where = (error.file ?? error.machine)!;
    if (error.kind !== 'unknown') return fill(t.archiveError[error.kind], { file: where, machine: where });
    return validMachine(where) ? fill(t.archiveError.nothing, { machine: where }) : fill(t.configCheck.machine, { value: where });
}
