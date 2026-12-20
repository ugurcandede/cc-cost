// `cc-cost` and `cc-cost sync`: this machine synced and the page written if due; the bare command then prints the scan
// line, the summary of every machine, where the page is and the footer.
import { applyFilter } from '../../core/aggregate.ts';
import { fill } from '../../i18n/index.ts';
import { summary as summaryText, summaryJson } from '../../reports/reports.ts';
import type { Context } from '../context.ts';
import type { SyncDeps } from '../data.ts';
import { pageWhere, writePage, type PageDeps } from '../page.ts';
import { filter, footer, load, problems, say, syncHere } from './reports.ts';

// The exit code
export async function summary(ctx: Context, deps: SyncDeps & PageDeps): Promise<number> {
    const { flags, t, paint } = ctx;
    const page = deps.pageFiles();
    if (ctx.args[0] === 'sync') {
        if ((await syncHere(ctx, deps)) && page) await writePage(ctx, page);
        return 0;
    }
    const f = filter(ctx);
    const d = await load(ctx, deps);
    if (d.synced && page) await writePage(ctx, page, d.files);
    const rows = applyFilter(d.rows, f);
    if (flags.json) say(ctx, JSON.stringify(summaryJson(t, rows), null, 2));
    else {
        if (d.synced) say(ctx, fill(t.scanned, { machine: d.synced.machine, files: d.synced.files, dupes: d.synced.duplicates }));
        say(ctx, '\n' + (rows.length ? summaryText(t, paint, rows) : t.noData));
        say(ctx, '\n' + (page ? fill(t.dashboard, { file: pageWhere(ctx) }) : t.pageNotBuilt));
    }
    problems(ctx, d);
    await footer(ctx, d, deps);
    return 0;
}
