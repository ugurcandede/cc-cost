// `cc-cost report`: this machine synced, the page written if due, then dashboard.html opened from the data folder.
// With a server, --serve or --keep, the page and the data are handed to the browser from memory instead (serve.ts):
// while the page is open, or with --keep until the process is stopped, at an address that stays for a bookmark.
import { randomBytes } from 'node:crypto';
import { fill } from '../../i18n/index.ts';
import { saveConfig } from '../config.ts';
import type { Context } from '../context.ts';
import type { SyncDeps } from '../data.ts';
import { pageWhere, writePage, type PageDeps } from '../page.ts';
import { serve, type After, type Listen } from '../serve.ts';
import { syncHere } from './reports.ts';

// A program started and left running, as a browser opener: false when it could not be started (none installed)
export type Launch = (cmd: string, args: string[]) => Promise<boolean>;

export interface DashboardDeps extends SyncDeps, PageDeps {
    launch: Launch;
    listen: Listen;
    after: After;
}

// The system's own opener for a file or an address; the target is one argument, which no shell reads
export function opener(platform: NodeJS.Platform, target: string): [string, string[]] {
    if (platform === 'darwin') return ['open', [target]];
    if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', target]];
    return ['xdg-open', [target]];
}

export const REPORT_PORT = 47210;

// report --keep's path: made once, 128 random bits, and kept in the config (written readable by its owner only)
function reportToken(ctx: Context): string {
    // one typed into the file by hand that is shorter is made anew
    if (/^[0-9a-f]{32,}$/i.test(ctx.config.reportToken ?? '')) return ctx.config.reportToken!;
    ctx.config = { ...ctx.config, reportToken: randomBytes(16).toString('hex') };
    saveConfig(ctx.paths.configFile, ctx.config);
    return ctx.config.reportToken!;
}

// The exit code
export async function dashboard(ctx: Context, deps: DashboardDeps): Promise<number> {
    const { flags, settings, t, io } = ctx;
    // a port typed into the file by hand: refused before anything is synced or written
    const port = ctx.config.reportPort ?? REPORT_PORT;
    if (flags.keep && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
        io.err(fill(t.configCheck.reportPort, { value: String(port) }));
        return 1;
    }
    const page = deps.pageFiles();
    if (!page) {
        io.err(t.pageNotBuilt);
        return 1;
    }
    // In SSH mode too, as every command: the page shows current data. Nothing of the data is kept here; only cc-cost's
    // own config and lock files are written, as by any command.
    if (!flags['no-sync']) await syncHere(ctx, deps);
    // also with --no-sync: the page is not usage data
    await writePage(ctx, page);
    const open = async (target: string) => !flags['no-open'] && deps.launch(...opener(io.platform, target));

    if (!settings.remote && !flags.serve && !flags.keep) {
        const file = pageWhere(ctx);
        if (!(await open(file))) io.out(fill(t.dashboard, { file }));
        return 0;
    }
    const keep = flags.keep ? { port, token: reportToken(ctx) } : undefined;
    const files = await ctx.store.read('all');
    let served;
    try {
        served = await serve(files, () => ctx.store.read('all'), deps, keep);
    } catch (e) {
        const inUse = keep && (e as NodeJS.ErrnoException).code === 'EADDRINUSE';
        io.err(inUse ? fill(t.portInUse, { port: keep.port }) : fill(t.serveFailed, { reason: (e as Error).message }));
        return 1;
    }
    try {
        io.out(fill(keep ? t.servedKeep : t.served, { url: served.url }));
        await open(served.url);
    } catch (e) {
        // never a server left behind a failure
        served.stop();
        await served.closed;
        throw e;
    }
    // with --keep the listening server holds the process until it is stopped (Ctrl-C ends it at once: nothing to save)
    if (!keep) await served.closed;
    return 0;
}
