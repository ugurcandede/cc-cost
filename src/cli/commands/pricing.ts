// `cc-cost pricing`: the price table in use, fetched again with --refresh. A table fetched is saved as this
// machine's prices file; before the first sync there is no machine to save it under.
import { loadPrices } from '../../archive/prices.ts';
import { sourceName } from '../../core/pricing.ts';
import { fill } from '../../i18n/index.ts';
import type { Context } from '../context.ts';
import type { SyncDeps } from '../data.ts';
import { rate, table } from '../format.ts';
import { say } from './reports.ts';

// The exit code
export async function pricing(ctx: Context, deps: SyncDeps): Promise<number> {
    const { flags, settings, t, paint } = ctx;
    const r = await loadPrices(await ctx.store.read('all'), {
        machine: settings.machine ?? '', now: ctx.io.now(), offline: flags.offline, refresh: flags.refresh, fetch: deps.fetch,
    });
    if (r.write && settings.machine) await ctx.store.write(r.write);
    const p = r.table;
    if (flags.json) {
        say(ctx, JSON.stringify(p, null, 2));
        return 0;
    }
    const rows = [...Object.entries(p.models), ...Object.entries(p.fast).map(([m, v]): [string, readonly number[]] => [m + '-fast', v])];
    const head = [t.col.model, t.col.input, t.col.write5m, t.col.write1h, t.col.read, t.col.output];
    say(ctx, t.pricesTitle + '\n' + table(paint, head, rows.map(([m, v]) => [m, ...v.map(rate)])));
    const date = p.date.slice(0, 10);
    const source = sourceName(t, p.source);
    say(ctx, '\n' + (r.note
        ? fill(t.pricesFallback, { reason: fill(t.priceNote[r.note], { detail: String(r.detail) }), source, date })
        : fill(t.pricesLive, { source, date })));
    if (r.badOverrides) say(ctx, t.badOverrides);
    return 0;
}
