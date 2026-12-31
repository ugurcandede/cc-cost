// The report commands, and what they share with the bare command: the filters, this machine's sync, the data
// loaded and priced, and the footer.
import { ArchiveError } from '../../archive/files.ts';
import { loadPrices } from '../../archive/prices.ts';
import { applyFilter, applyHourFilter, hourFilterable, localClock, matches, type Filter } from '../../core/aggregate.ts';
import { sourceName } from '../../core/pricing.ts';
import { firstOfLast } from '../../core/view.ts';
import { fill } from '../../i18n/index.ts';
import {
    blocksReport, byMachineReport, dimensionJson, dimensionReport, DIMENSIONS, insights, limitsInRange, periodJson, periodReport, PERIODS, planReport,
    renderCsv, renderTable, type Dimension, type Period, type Report,
} from '../../reports/reports.ts';
import type { Context } from '../context.ts';
import { loadAll, message, syncThisMachine, type SyncDeps } from '../data.ts';
import { isNewer, latestVersion, updateCache } from '../update.ts';

export const TABLES: string[] = [...PERIODS, ...DIMENSIONS, 'plan', 'blocks'];
export const REPORTS: string[] = [...TABLES, 'insights'];

// A flag the command cannot run with: its message, exit 1
export class UsageError extends Error {}

export const say = (ctx: Context, text: string) => {
    if (!ctx.flags.quiet) ctx.io.out(text);
};

const list = (v: string[] | undefined) => v?.flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);

function date(ctx: Context, flag: string, v: string | undefined) {
    if (v !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UsageError(fill(ctx.t.badDate, { flag, value: v }));
    return v;
}

export function count(ctx: Context, flag: string, v: string | undefined) {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new UsageError(fill(ctx.t.badNumber, { flag, value: v }));
    return n;
}

// The filters, checked before anything is read
export function filter(ctx: Context): Filter {
    const { flags } = ctx;
    if (flags.last !== undefined && flags.since !== undefined) throw new UsageError(fill(ctx.t.conflict, { a: '--last', b: '--since' }));
    const last = count(ctx, '--last', flags.last);
    // the same days as the page's periods: calendar days, so a day of 23 or 25 hours counts once
    const today = localClock(ctx.settings.timezone)(ctx.io.now().toISOString()).d;
    return {
        since: last ? firstOfLast(today, last) : date(ctx, '--since', flags.since),
        until: date(ctx, '--until', flags.until),
        machine: list(flags.machine),
        account: list(flags.account),
        project: list(flags.project),
        model: list(flags.model),
        session: list(flags.session),
        agent: list(flags.agent),
        skill: list(flags.skill),
        mcp: list(flags.mcp),
    };
}

// This machine synced; while it is being renamed or another sync runs, a line on stderr saying so (none with --quiet)
// and nothing synced
export async function syncHere(ctx: Context, deps: SyncDeps) {
    if (!ctx.settings.claudeDirs.length) ctx.io.err(ctx.t.noClaudeDirs);
    const r = await syncThisMachine(ctx, deps);
    if (!r.skipped) return r;
    if (!ctx.flags.quiet) ctx.io.err(r.skipped === 'rename' ? ctx.t.renameRunning : ctx.t.syncRunning);
    return undefined;
}

// Every machine's data, priced, after this machine's sync unless --no-sync. Without a sync nothing is written:
// prices are fetched if due, but saved by the next sync.
export async function load(ctx: Context, deps: SyncDeps) {
    const synced = ctx.flags['no-sync'] ? undefined : await syncHere(ctx, deps);
    const prices = synced?.prices ?? await loadPrices(await ctx.store.read('all'), {
        machine: ctx.settings.machine ?? '', now: ctx.io.now(), offline: ctx.flags.offline, fetch: deps.fetch,
    });
    return { ...(await loadAll(ctx, prices.table)), prices, synced };
}
export type Data = Awaited<ReturnType<typeof load>>;

// Files of other machines that did not load: named on stderr, also beside --json and --csv
export function problems(ctx: Context, d: Data) {
    if (!ctx.flags.quiet) for (const p of d.problems) ctx.io.err(message(new ArchiveError(p.kind, { file: p.file }), ctx));
}

// What the numbers rest on, and what to do next; only under a report for people
export async function footer(ctx: Context, d: Data, deps: SyncDeps) {
    const { flags, t, paint, pkg } = ctx;
    if (flags.json || flags.csv || flags.quiet) return;
    const { table, note, detail, badOverrides } = d.prices;
    if (note)
        ctx.io.out(fill(t.pricesFallback, { reason: fill(t.priceNote[note], { detail: String(detail) }), source: sourceName(t, table.source), date: table.date.slice(0, 10) }));
    if (badOverrides) ctx.io.out(t.badOverrides);
    if (d.unknown.size) ctx.io.out(fill(t.unknownModels, { list: [...d.unknown].join(', ') }));
    // Before setup has run: a nudge, once the first numbers are on screen
    if (!ctx.config.setup) ctx.io.out('\n' + paint('dim', t.setupHint));
    // At most one registry check a day, and never offline
    if (flags.offline) return;
    const latest = await latestVersion(pkg.name, updateCache(ctx.paths.configDir), { fetch: deps.fetch, now: ctx.io.now() });
    if (latest && isNewer(latest, pkg.version)) ctx.io.out('\n' + paint('yellow', fill(t.update.available, { latest, current: pkg.version })));
}

// daily … insights: the exit code
export async function report(ctx: Context, deps: SyncDeps): Promise<number> {
    const { flags, settings, t, paint, io } = ctx;
    const cmd = ctx.args[0]!;
    const f = filter(ctx);
    const limit = count(ctx, '--limit', flags.limit) ?? (['sessions', 'projects', 'blocks'].includes(cmd) ? 20 : undefined);
    const d = await load(ctx, deps);
    const rows = applyFilter(d.rows, f);
    // limit events kept by the machine and account filters
    const limits = limitsInRange(d.limits, settings.timezone, f.since, f.until, (l) => matches(f.machine, l.machine) && matches(f.account, l.accountName));
    const emit = (r: Report, json: unknown, empty: boolean) =>
        say(ctx, flags.json ? JSON.stringify(json, null, 2) : flags.csv ? renderCsv(r) : empty ? t.noData : renderTable(paint, r));

    if (PERIODS.includes(cmd as Period)) {
        const p = cmd as Period;
        emit(periodReport(t, rows, p, { breakdown: flags.breakdown, flat: flags.csv }), periodJson(rows, p, flags.breakdown), !rows.length);
    } else if (cmd === 'accounts' && flags['by-machine']) {
        const r = byMachineReport(t, rows, limit);
        emit(r.report, r.json, !rows.length);
    } else if (DIMENSIONS.includes(cmd as Dimension)) {
        const dim = cmd as Dimension;
        emit(dimensionReport(t, rows, dim, limit, flags.csv), dimensionJson(t, rows, dim, limit), !rows.length);
    } else if (cmd === 'plan') {
        const p = planReport(t, paint, rows, limits, { timezone: settings.timezone, plan: ctx.config.plan, accounts: d.accounts });
        emit(p.report, p.json, !rows.length);
        // The account table follows the monthly one in the terminal; JSON carries both, CSV the monthly one
        if (!flags.json && !flags.csv && rows.length) say(ctx, '\n' + renderTable(paint, p.accountsReport) + '\n\n' + p.notes.join('\n'));
    } else if (cmd === 'blocks') {
        if (!hourFilterable(f)) io.err(t.hourFilters);
        const hours = applyHourFilter(d.hours, f);
        // the windows are found from every hour and limit, the filters choose what they add up
        const r = blocksReport(t, d.hours, d.limits, { timezone: settings.timezone, limit, now: io.now(), shown: { hours, limits } });
        const json = r.rows.map((row) => Object.fromEntries(r.cols.map((c, i) => [c.title, row[i]])));
        emit(r, json.map((o) => ({ ...o, start: o[t.col.start], end: o[t.col.end] })), !hours.length);
    } else {
        const hours = hourFilterable(f) ? applyHourFilter(d.hours, f) : undefined;
        const r = insights(t, paint, { rows, hours, limits, table: d.prices.table, timezone: settings.timezone });
        say(ctx, flags.json ? JSON.stringify(r.json, null, 2) : rows.length ? r.text : t.noData);
    }
    problems(ctx, d);
    await footer(ctx, d, deps);
    return 0;
}
