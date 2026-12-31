// The page in the data folder: dashboard.html and its hashed assets, as the build left them in dist/. A shared file:
// written only when this cc-cost's page is newer than the stored one, so every machine of one version writes the same.
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from './context.ts';
import { isNewer } from './update.ts';

export const PAGE = 'dashboard.html';

export type PageFiles = Map<string, string>; // store path -> text, the assets before the html

export interface PageDeps {
    pageFiles: () => PageFiles | undefined; // none in a checkout that was never built
}

// The built page in a dist folder: dashboard.html and every file of dashboard/; none when either is missing
export function pageFiles(dist: string): PageFiles | undefined {
    const files: PageFiles = new Map();
    try {
        const html = fs.readFileSync(path.join(dist, PAGE), 'utf8');
        for (const f of fs.readdirSync(path.join(dist, 'dashboard'))) files.set(`dashboard/${f}`, fs.readFileSync(path.join(dist, 'dashboard', f), 'utf8'));
        return files.set(PAGE, html);
    } catch {
        return undefined;
    }
}

const meta = (html: string, name: string) => new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html)?.[1];

// A stored page that is not 3.0's (2.0's, or none) is always replaced; a 3.0 page only by a newer version
export function pageDue(stored: string | undefined, ours: string): boolean {
    if (stored === undefined || meta(stored, 'cc-cost-page') !== '3') return true;
    const theirs = meta(stored, 'cc-cost-version');
    return theirs === undefined || isNewer(meta(ours, 'cc-cost-version')!, theirs);
}

// The page written if due: the assets first, so a page is never seen naming one not there yet. Older assets stay, as a
// page still open may need them. `files` holds what was just read of the store, else this machine's part is read.
export async function writePage(ctx: Context, page: PageFiles, files?: Map<string, string>) {
    const { machine } = ctx.settings;
    files ??= await ctx.store.read(machine ? { own: machine } : 'all');
    const html = page.get(PAGE)!;
    if (!pageDue(files.get(PAGE), html)) return;
    await ctx.store.write(new Map([...[...page].filter(([p]) => p !== PAGE), [PAGE, html]]));
}

// Where the page is, for the user: a path, or user@host:path on a server
export const pageWhere = ({ settings }: Context) => (settings.remote ? `${settings.remote}/${PAGE}` : path.join(settings.dataDir!, PAGE));
