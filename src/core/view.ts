// What every dashboard screen shows, and the figures the terminal's plan, blocks and insights reports print: the page
// and the terminal compute with this same code. No node: imports.

import {
    agentOf, applyFilter, applyHourFilter, avgContext, bucketsOf, byCost, cacheHitRatio, contextTokens, costOf as priceOf, daysBetween, groupBy, localClock, minutesOf,
    modelLabel, priceRows, repriceAs, totals, type Account, type MachineLimit, type PricedHour, type PricedRow, type Totals,
} from './aggregate.ts';
import { PLANS, planPrice } from './plans.ts';
import { priceFor, tiersFor, type Price, type PriceTable } from './pricing.ts';
import { CTX_BOUNDS, T, UNKNOWN, type Snapshot } from './types.ts';

const at = (t: Totals, i: number) => t.t[i]!;
const pctOf = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// A group's first and last day; a group has at least one row
export const span = (t: Totals) => {
    const days = [...t.days].sort();
    return { first: days[0]!, last: days[days.length - 1]! };
};

// The day n days after (or before, n < 0) a date
export const shiftDay = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// The first of the last n days, today included
export const firstOfLast = (today: string, n: number) => shiftDay(today, 1 - n);

// The session's project and machine; the id always comes from these rows
export const sessionInfo = (rows: PricedRow[], id: string) => {
    const r = rows.find((x) => x.s === id)!;
    return { project: r.p, machine: r.machine };
};

// Groups of the rows that have a value for the key, costliest first
export const groupsOf = (rows: PricedRow[], key: (r: PricedRow) => string | undefined) =>
    byCost(groupBy(rows.filter((r) => key(r) !== undefined), (r) => key(r)!));

// Legacy data has no session ids; lumped together it would pose as one huge session.
const withSession = (rows: PricedRow[]) => rows.filter((r) => r.s !== UNKNOWN);

// Sessions, costliest first
export const sessionGroups = (rows: PricedRow[]) => byCost(groupBy(withSession(rows), (r) => r.s));

// ---------- limits and plans

// Limit events filtered to a date range, by local date
export function limitsInRange(limits: MachineLimit[], timezone: string, since?: string, until?: string, keep?: (l: MachineLimit) => boolean) {
    const clock = localClock(timezone);
    return limits.filter((l) => {
        const d = clock(l.ts).d;
        return (!since || d >= since) && (!until || d <= until) && (!keep || keep(l));
    });
}

// What an account costs a month: its plan as the machines that read it recorded, the configured plan for
// rows from before accounts were told apart, or unknown
export function accountPlan(id: string, accounts: Map<string, Account>, fallback?: string) {
    const a = accounts.get(id);
    const plan = a?.plan ?? (id === UNKNOWN ? fallback : undefined);
    return { plan, price: planPrice(plan, a?.price) };
}

export interface PlanLine {
    days: number;
    cost: number;
    perMonth: number; // the cost over 30 days at the line's pace
    multiples: number[]; // perMonth against each of the plans listed
    hits: number;
}

// The plan report's figures: each month and the whole range against every plan (Team's only next to an account on
// Team), and each account against its own plan. The total sets everything against what the paid plans cost together;
// a sponsored seat shows its cost but stays out of the multiple.
export function planFigures(rows: PricedRow[], limits: MachineLimit[], opts: { timezone: string; plan?: string; accounts: Map<string, Account> }) {
    const dates = [...new Set(rows.map((r) => r.d))].sort();
    const first = dates[0] ?? '', last = dates[dates.length - 1] ?? '';
    const clock = localClock(opts.timezone);
    const hitsIn = (month?: string) => limits.filter((l) => l.status === 'rejected' && (!month || clock(l.ts).d.startsWith(month))).length;
    const onTeam = [...new Set(rows.map((r) => r.account))].some((id) => accountPlan(id, opts.accounts, opts.plan).plan?.startsWith('team'));
    const plans = Object.entries(PLANS).filter(([k]) => onTeam || !k.startsWith('team'));
    const line = (days: number, cost: number, hits: number): PlanLine => {
        const perMonth = days ? (cost / days) * 30 : 0;
        return { days, cost, perMonth, multiples: plans.map(([, price]) => perMonth / price), hits };
    };
    const months = [...groupBy(rows, (r) => r.d.slice(0, 7))].sort((a, b) => a[0].localeCompare(b[0])).map(([m, t]) => {
        // calendar days of the month that fall inside the recorded range; idle days count, days before the first record don't
        const [y, mo] = m.split('-').map(Number) as [number, number];
        const monthEnd = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
        const from = m + '-01' > first ? m + '-01' : first;
        const to = monthEnd < last ? monthEnd : last;
        return { month: m, ...line(daysBetween(from, to), t.cost, hitsIn(m)) };
    });
    const total = line(first ? daysBetween(first, last) : 0, totals(rows).cost, hitsIn());
    const accounts = byCost(groupBy(rows, (r) => r.account)).map(([id, t]) => {
        const { first: from, last: to } = span(t);
        const days = daysBetween(from, to);
        const per30 = (t.cost / days) * 30;
        const { plan, price } = accountPlan(id, opts.accounts, opts.plan);
        const hits = limits.filter((l) => l.status === 'rejected' && l.account === id).length;
        const name = rows.find((r) => r.account === id)!.accountName;
        return { id, name, plan, price, days, cost: t.cost, per30, multiple: price ? per30 / price : undefined, hits };
    });
    const paid = accounts.filter((a) => a.price);
    const paidPrice = sum(paid.map((a) => a.price!));
    const paidPer30 = sum(paid.map((a) => a.per30));
    return {
        plans, onTeam, months, total, accounts,
        paid: { accounts: paid, price: paidPrice, per30: paidPer30, multiple: paidPrice ? paidPer30 / paidPrice : undefined },
    };
}
export type PlanFigures = ReturnType<typeof planFigures>;

// ---------- 5-hour blocks

type Clock = ReturnType<typeof localClock>;
// Hours on one count of local wall-clock hours
export const hourIndex = (d: string, h: number) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h) / 36e5;
// A UTC epoch minute in minutes on that count
const wallMinute = (clock: Clock, minute: number) => {
    const k = clock(new Date(minute * 6e4).toISOString());
    return hourIndex(k.d, k.h) * 60 + k.min;
};
// Now on the same count, with the minutes
export const nowIndex = (now: Date, timezone: string) => wallMinute(localClock(timezone), now.getTime() / 6e4) / 60;
// Local "YYYY-MM-DD HH:MM" of a UTC epoch minute
export const minuteLabel = (clock: Clock, minute: number) => {
    const k = clock(new Date(minute * 6e4).toISOString());
    return `${k.d} ${String(k.h).padStart(2, '0')}:${String(k.min).padStart(2, '0')}`;
};
// The UTC epoch minute at which a local hour starts (the second look settles an hour next to a clock change)
const hourStart = (clock: Clock, d: string, h: number) => {
    const local = hourIndex(d, h) * 60;
    const offset = (at: number) => wallMinute(clock, at) - at;
    const first = local - offset(local);
    return local - offset(first);
};

export interface Block {
    account: string;
    name: string;
    start: number; // UTC epoch minute (epoch ms / 60,000)
    end: number; // start + 5 hours, or earlier when Claude's reset time shows the next window began sooner
    cost: number;
    calls: number;
    tokens: number;
    hits: number;
}

const WINDOW = 300; // minutes

// A whole count shared in proportion to `weights`, in whole parts that add up to it: each part rounded down, then the
// ones left over to the largest remainders (the earlier on a tie)
function whole(total: number, weights: number[]): number[] {
    const sum = weights.reduce((a, b) => a + b, 0);
    const exact = weights.map((w) => (total * w) / sum);
    const parts = exact.map(Math.floor);
    const left = total - parts.reduce((a, b) => a + b, 0);
    const order = parts.map((_, i) => i).sort((a, b) => exact[b]! - parts[b]! - (exact[a]! - parts[a]!) || a - b);
    for (let k = 0; k < left; k++) parts[order[k]!]!++;
    return parts;
}

// Claude's usage limits reset in 5-hour windows: the first call opens one, it closes 5 hours later, and the first call at
// or after its end opens the next. Calls count by their minute (HourRow.um); a row from before 3.0 has none and counts
// at the top of its local hour. A rejected five_hour limit with its reset time fixes the window it fell in: it ends at
// the reset and began 5 hours before (a window opened by an earlier call is cut short there). Every account has its own
// windows, found from all its rows and limits on every machine; `shown` (default: all of them) picks the rows and limits
// the windows add up, and a window is listed when it holds one of those rows, or a hit and no call at all. A row whose
// minutes fall in two windows is shared between them by its minutes: its cost as it falls, its calls and tokens in whole
// numbers that add up to the row's. Sorted by start, then name.
export function blocksOf(hours: PricedHour[], limits: MachineLimit[], timezone: string, shown = { hours, limits }): Block[] {
    const clock = localClock(timezone);
    const minuteOf = (ts: string) => Math.floor(Date.parse(ts) / 6e4);
    const kept = new Set(shown.hours);
    const blocks: Block[] = [];
    for (const account of new Set(hours.map((h) => h.account))) {
        const own = hours.filter((h) => h.account === account).map((h) => ({ h, at: h.um ? minutesOf(h.um) : [hourStart(clock, h.d, h.h)] }));
        // Claude's reset times, each with the moment its limit was hit, which lies in the 5 hours before it
        const resets = limits
            .filter((l) => l.account === account && l.status === 'rejected' && l.type === 'five_hour' && l.resetsAt !== undefined)
            .map((l) => ({ end: l.resetsAt! / 60, at: minuteOf(l.ts) }))
            .filter((r) => r.at >= r.end - WINDOW && r.at < r.end);
        const mine: Block[] = [];
        for (const m of [...new Set([...own.flatMap((x) => x.at), ...resets.map((r) => r.at)])].sort((a, b) => a - b)) {
            // a minute inside a reset's 5 hours belongs to that window, whatever an earlier call opened; else to the open one
            const last = mine[mine.length - 1];
            const reset = resets.find((r) => m >= r.end - WINDOW && m < r.end);
            const start = reset ? reset.end - WINDOW : m;
            if (last && (reset ? start <= last.start : m < last.end)) continue;
            if (last && last.end > start) last.end = start;
            mine.push({ account, name: own[0]!.h.accountName, start, end: start + WINDOW, cost: 0, calls: 0, tokens: 0, hits: 0 });
        }
        // the last window starting at or before a minute: the one that holds it (by halves, for years of windows)
        const holding = (m: number) => {
            let lo = 0, hi = mine.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (mine[mid]!.start <= m) lo = mid;
                else hi = mid - 1;
            }
            return mine[lo]!;
        };
        const busy = new Set<Block>(), listed = new Set<Block>();
        for (const { h, at } of own) {
            const minutes = new Map<Block, number>();
            for (const m of at) {
                const b = holding(m);
                minutes.set(b, (minutes.get(b) ?? 0) + 1);
                busy.add(b);
            }
            if (!kept.has(h)) continue;
            const parts = [...minutes.values()];
            const calls = whole(h.t[T.calls] ?? 0, parts), tokens = whole(contextTokens(h.t) + (h.t[T.output] ?? 0), parts);
            [...minutes.keys()].forEach((b, i) => {
                b.cost += (h.cost * parts[i]!) / at.length;
                b.calls += calls[i]!;
                b.tokens += tokens[i]!;
                listed.add(b);
            });
        }
        // a hit lists a window without any call (spent elsewhere, on claude.ai say); one with calls the filters hide stays out
        for (const l of shown.limits) {
            if (l.status !== 'rejected' || l.account !== account) continue;
            const m = minuteOf(l.ts), b = mine.find((x) => m >= x.start && m < x.end);
            if (!b) continue;
            b.hits++;
            if (!busy.has(b)) listed.add(b);
        }
        blocks.push(...mine.filter((b) => listed.has(b)));
    }
    return blocks.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

// The windows of a selection: found from every row and limit, adding up those its filters keep
const windowsOf = (sel: Selection) => blocksOf(sel.data.hours, sel.data.limits, sel.timezone, { hours: sel.blockHours, limits: sel.blockLimits });

// Hours left in a window at `nowAt` (a UTC epoch minute: now.getTime() / 60,000), when it is open
export const hoursLeft = (b: Block, nowAt: number) => {
    const left = (b.end - nowAt) / 60;
    return nowAt >= b.start && left > 0 ? left : undefined;
};

// A limit's kind in words: the known ones by name, one Claude Code adds later in its own words. `L`: the language's
// texts (src/i18n); the JSON reports keep the raw type.
export const limitName = (L: { limitTypes: Record<string, string>; otherLimit: string }, type: string) =>
    Object.hasOwn(L.limitTypes, type) ? L.limitTypes[type]! : L.otherLimit.replace('{type}', type.replace(/_/g, ' '));

// ---------- insights

export interface InsightInput {
    rows: PricedRow[];
    hours: PricedHour[] | undefined; // undefined when the filters can't apply to hourly data
    limits: MachineLimit[];
    table: PriceTable;
    timezone: string;
}

function topBy<K>(entries: Iterable<[K, number]>): [K, number] | undefined {
    let best: [K, number] | undefined;
    for (const e of entries) if (!best || e[1] > best[1]) best = e;
    return best;
}

// Part of each row's cache reads that went to context beyond 200K tokens, assuming its calls sat at the row's average
export const above200k = (rows: PricedRow[]) =>
    rows.reduce((acc, r) => {
        const avg = avgContext(r.t);
        return acc + (avg > 200_000 ? r.c[2] * (1 - 200_000 / avg) : 0);
    }, 0);

export const CONTEXT_BUCKETS = [T.ctx50k, T.ctx200k, T.ctx500k, T.ctxOver500k];

// What the same tokens would cost on each model in use, at its ordinary price, cheapest first
export const sameTokensOn = (rows: PricedRow[], table: PriceTable) =>
    [...new Set(rows.map((r) => r.m))]
        .flatMap((m) => {
            const cost = repriceAs(rows, table, m);
            return cost === undefined ? [] : [{ model: m, cost }];
        })
        .sort((a, b) => a.cost - b.cost);

export function insightFigures({ rows, hours, limits, table }: InsightInput) {
    const g = totals(rows);
    const dates = [...g.days].sort();
    const weekdays = new Map<number, number>();
    for (const r of rows) {
        const w = new Date(r.d + 'T00:00:00Z').getUTCDay();
        weekdays.set(w, (weekdays.get(w) ?? 0) + r.cost);
    }
    const hourCost = new Map<number, number>();
    for (const h of hours ?? []) hourCost.set(h.h, (hourCost.get(h.h) ?? 0) + h.cost);
    const hits = limits.filter((l) => l.status === 'rejected');
    const hitTypes = new Map<string, number>();
    for (const l of hits) hitTypes.set(l.type, (hitTypes.get(l.type) ?? 0) + 1);
    return {
        g,
        dates,
        calendar: dates.length ? daysBetween(dates[0]!, dates[dates.length - 1]!) : 0,
        above200k: above200k(rows),
        buckets: CONTEXT_BUCKETS.map((i) => at(g, i)),
        bigSessions: [...groupBy(withSession(rows), (r) => r.s)].sort((a, b) => b[1].c[2] - a[1].c[2]).slice(0, 5),
        agents: groupsOf(rows, agentOf),
        skills: groupsOf(rows, (r) => r.k),
        mcp: groupsOf(rows, (r) => r.x),
        effort: groupsOf(rows, (r) => r.e),
        models: byCost(groupBy(rows, modelLabel)),
        whatIf: sameTokensOn(rows, table),
        fast: rows.filter((r) => r.f).reduce((a, r) => a + r.cost, 0),
        busiestDay: topBy(weekdays), // 0 is Sunday
        busiestHour: topBy(hourCost),
        hits,
        hitTypes,
        lastHit: hits.map((l) => l.ts).sort().pop(),
    };
}

// ---------- what the page shows: a choice of period and filters

// A named period ends today, yesterday's included; a range is two days, both included, in the page's time zone
export type Named = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'month' | 'all';
export type Period = Named | { from: string; to: string };
export const PERIODS: Named[] = ['today', 'yesterday', '7d', '30d', '90d', 'month', 'all'];

// The page's filters pick values from lists, so they match exactly (the CLI's match parts of names); an account by id
export interface Filters {
    machine?: string[];
    project?: string[];
    model?: string[];
    account?: string;
}

// Every machine's data, priced. `plan`: the plan for rows that belong to no account (rows from before accounts were
// told apart), as the CLI's configured plan. Without one (the page), the plan the header of the machine those rows come
// from names; when several machines have such rows, the most recently updated one with a plan (a 2.0 header without a
// date counts as the oldest).
export interface ViewData extends ReturnType<typeof priceRows> {
    snaps: Snapshot[];
    table: PriceTable;
    plan?: string;
}
const ownerlessPlan = (snaps: Snapshot[]) =>
    snaps.filter((s) => s.plan && !s.unassigned && s.rows.some((r) => !r.ac)).sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''))[0]?.plan;
export const viewData = (snaps: Snapshot[], table: PriceTable, plan = ownerlessPlan(snaps)): ViewData => ({ ...priceRows(snaps, table), snaps, table, plan });

// A period's first and last day; no first day for all of it
export function periodRange(period: Period, today: string): { from?: string; to: string } {
    if (typeof period === 'object') return { from: period.from, to: period.to };
    if (period === 'yesterday') return { from: shiftDay(today, -1), to: shiftDay(today, -1) };
    const from = { today, '7d': firstOfLast(today, 7), '30d': firstOfLast(today, 30), '90d': firstOfLast(today, 90), month: today.slice(0, 7) + '-01', all: undefined }[period];
    return { from, to: today };
}

// Model labels in the order they first appear, by date then name: what colorOf counts unlisted models by
function seenModels(rows: PricedRow[]): string[] {
    const first = new Map<string, string>();
    for (const r of rows) {
        const m = modelLabel(r), d = first.get(m);
        if (d === undefined || r.d < d) first.set(m, r.d);
    }
    return [...first].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0])).map(([m]) => m);
}

export function select(data: ViewData, period: Period, filters: Filters, now: Date, timezone: string) {
    const today = localClock(timezone)(now.toISOString()).d;
    const { from: since, to: until } = periodRange(period, today);
    // a period ending today keeps what a machine east of this one recorded after it
    const end = until < today ? until : undefined;
    const one = (wanted: string[] | undefined, v: string) => !wanted?.length || wanted.includes(v);
    const owned = (x: { machine: string; account: string }) => one(filters.machine, x.machine) && (!filters.account || x.account === filters.account);
    const kept = data.rows.filter((r) => owned(r) && one(filters.project, r.p) && one(filters.model, modelLabel(r)));
    const keptHours = data.hours.filter((h) => owned(h) && one(filters.model, modelLabel(h)));
    const keptLimits = limitsInRange(data.limits, timezone, undefined, undefined, owned);
    const first = kept.reduce((a, r) => (!end || r.d <= end) && (!a || r.d < a) ? r.d : a, '');
    const from = since && (!first || since > first) ? since : first;
    // the same span just before, for a comparison; only when the archive covers all of it
    const length = since ? daysBetween(since, until) : 0;
    const before = since && shiftDay(since, -length);
    const previous = before && first && first <= before ? applyFilter(kept, { since: before, until: shiftDay(since, -1) }) : undefined;
    return {
        data, period, filters, now, timezone, today, since,
        until, // the period's last day: today, or the end of a range or yesterday
        from, // the first day the period covers: its start, or the first day the filters keep when later; '' with neither
        rows: applyFilter(kept, { since, until: end }),
        hours: applyHourFilter(keptHours, { since, until: end }),
        limits: limitsInRange(keptLimits, timezone, since, end),
        previous,
        todayRows: kept.filter((r) => r.d === today), // the "right now" strip's, whatever the period
        monthRows: kept.filter((r) => r.d >= today.slice(0, 7) + '-01' && r.d <= today), // this calendar month's so far, whatever the period
        // the hours and limits the filters keep, every date: what the 5-hour windows add up (windowsOf)
        blockHours: keptHours,
        blockLimits: keptLimits,
        partialHours: !!filters.project?.length, // hourly data has no project: a project filter leaves it whole
        seen: seenModels(data.rows),
    };
}
export type Selection = ReturnType<typeof select>;

// Calendar days from the period's first day to its last, or to the last day recorded when later
function dayList(sel: Selection): string[] {
    if (!sel.from) return [];
    const last = sel.rows.reduce((a, r) => (r.d > a ? r.d : a), sel.until);
    return Array.from({ length: daysBetween(sel.from, last) }, (_, i) => shiftDay(sel.from, i));
}

const isWeekday = (d: string) => ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
const costOf = (rows: PricedRow[]) => rows.reduce((a, r) => a + r.cost, 0);
const daysInMonth = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate();

const planOf = (sel: Selection) => planFigures(sel.rows, sel.limits, { timezone: sel.timezone, plan: sel.data.plan, accounts: sel.data.accounts });

// The receipt's lines: the cost items with money, costliest first, as the terminal's summary lists them
const ITEMS = [['read', 2], ['write', 1], ['output', 3], ['input', 0], ['web', 4]] as const;

// ---------- the daily chart's split

export type Split = 'model' | 'account' | 'project' | 'machine';
export const SPLITS: Split[] = ['model', 'account', 'project', 'machine'];
const splitKey: Record<Split, (r: PricedRow) => string> = { model: modelLabel, account: (r) => r.account, project: (r) => r.p, machine: (r) => r.machine };
// The series that holds the keys past the seventh, when there are more than seven
export const OTHER = '\0other';
const SHOWN = 7;

// What the cache saved: each row's cache reads at its input price instead of its cache-read price, tiers included; a
// row whose model has no price is left out
export const cacheSaving = (rows: PricedRow[], table: PriceTable) => {
    const gap = (p: Price): Price => [0, 0, 0, p[T.input] - p[T.read], 0];
    return rows.reduce((acc, r) => {
        const p = priceFor(table, r.m, !!r.f);
        return p ? acc + priceOf(r.t, gap(p), 0, bucketsOf(table, r).map((b) => ({ ...b, price: gap(b.price) })))[2] : acc;
    }, 0);
};

export function overview(sel: Selection, split: Split = 'model') {
    const g = totals(sel.rows);
    const items = ITEMS.map(([key, i]) => ({ key, cost: g.c[i], share: pctOf(g.c[i], g.cost) }))
        .filter((x) => x.cost > 0)
        .sort((a, b) => b.cost - a.cost);
    const plan = planOf(sel);
    // the pace counts the days so far: a day recorded after today (a machine east of this one) is left out
    const days = dayList(sel).filter((d) => d <= sel.today);
    const soFar = sel.rows.filter((r) => r.d <= sel.today);
    const workdays = days.filter(isWeekday);
    const perDay = days.length ? costOf(soFar) / days.length : 0;
    const before = sel.previous && costOf(sel.previous);

    // the chart's series: every model, or the costliest seven accounts, projects or machines and the rest as one
    const key = splitKey[split];
    const ranked = byCost(groupBy(sel.rows, key)).map(([k]) => k);
    const keys = split === 'model' || ranked.length <= SHOWN ? ranked : [...ranked.slice(0, SHOWN), OTHER];
    const shown = new Set(keys);
    const series = dayList(sel).map((d) => ({ d, total: 0, parts: {} as Record<string, number> }));
    const byDate = new Map(series.map((x) => [x.d, x]));
    for (const r of sel.rows) {
        const x = byDate.get(r.d)!, k = shown.has(key(r)) ? key(r) : OTHER;
        x.total += r.cost;
        x.parts[k] = (x.parts[k] ?? 0) + r.cost;
    }
    const names = new Map(sel.rows.map((r) => [key(r), split === 'account' ? r.accountName : key(r)]));

    // a day at twice the mean of the active days or more, and the session that cost most on it
    const byDay = byCost(groupBy(sel.rows, (r) => r.d));
    const top = byDay[0];
    const ratio = top ? top[1].cost / (g.cost / byDay.length) : 0;
    const topSession = top && sessionGroups(sel.rows.filter((r) => r.d === top[0]))[0];
    const hits = sel.limits.filter((l) => l.status === 'rejected');

    const nowAt = sel.now.getTime() / 6e4, clock = localClock(sel.timezone);
    const open = windowsOf(sel).flatMap((b) => {
        const left = hoursLeft(b, nowAt);
        return left === undefined ? [] : [{ ...b, start: minuteLabel(clock, b.start), end: minuteLabel(clock, b.end), left }];
    });

    const dates = [...g.days].sort();
    // the month-end estimate, for a period that ends today, whatever its start
    const endsToday = sel.until === sel.today;
    return {
        total: g.cost,
        calls: at(g, T.calls),
        items,
        saved: cacheSaving(sel.rows, sel.data.table), // what the same cache reads would have cost more at the input price
        paid: plan.paid, // what the paid plans cost together, against the period's pace
        pace: {
            days: days.length,
            perDay,
            perWorkday: workdays.length ? costOf(soFar.filter((r) => isWeekday(r.d))) / workdays.length : 0,
            // this calendar month: what it has cost so far, and the days after today at the period's pace
            projected: endsToday ? costOf(sel.monthRows) + perDay * (daysInMonth(sel.today) - +sel.today.slice(8)) : undefined,
            change: before ? (costOf(soFar) - before) / before : undefined, // against the same span just before
            // the days with usage, of the calendar days from the first to the last, as the terminal's insights count them
            active: dates.length,
            calendar: dates.length ? daysBetween(dates[0]!, dates.at(-1)!) : 0,
        },
        // a key's name: an account's label, OTHER as it is (the page names it)
        daily: { split, keys, names: keys.map((k) => names.get(k) ?? k), days: series },
        highlights: {
            peak: byDay.length > 1 && ratio >= 2
                ? { d: top![0], cost: top![1].cost, ratio, session: topSession && { id: topSession[0], ...sessionInfo(sel.rows, topSession[0]), cost: topSession[1].cost } }
                : undefined,
            avgContext: avgContext(g.t),
            maxContext: at(g, T.maxContext),
            cacheHit: cacheHitRatio(g.t),
            hits: { count: hits.length, last: hits.sort((a, b) => a.ts.localeCompare(b.ts)).at(-1) },
        },
        today: costOf(sel.todayRows),
        open,
    };
}

export function models(sel: Selection) {
    const g = totals(sel.rows);
    const tierTokens = new Map<string, number>();
    for (const r of sel.rows)
        for (const hi of Object.values(r.hi ?? {})) tierTokens.set(modelLabel(r), (tierTokens.get(modelLabel(r)) ?? 0) + sum(hi));
    const keys = [...new Map(sel.rows.map((r) => [modelLabel(r), r])).values()].sort((a, b) => modelLabel(a).localeCompare(modelLabel(b)));
    return {
        total: g.cost,
        rows: byCost(groupBy(sel.rows, modelLabel)).map(([model, t]) => ({
            model, cost: t.cost, share: pctOf(t.cost, g.cost), calls: at(t, T.calls), avgContext: avgContext(t.t), read: at(t, T.read), output: at(t, T.output),
            mix: [0, 1, 2, 3].map((i) => pctOf(t.c[i]!, t.c[0] + t.c[1] + t.c[2] + t.c[3])), // input, cache write, cache read, output
            tierTokens: tierTokens.get(model) ?? 0, // tokens priced at a higher tier for long prompts
        })),
        // the same tokens on each model in use, at its ordinary price, cheapest first
        reprice: sameTokensOn(sel.rows, sel.data.table).map((w) => ({ ...w, change: (w.cost - g.cost) / g.cost })),
        // every price a model in use is charged at; above: the prompt size a tier starts above, 0 for the ordinary price
        prices: keys.flatMap((r) => {
            const fast = !!r.f;
            return [{ above: 0, price: priceFor(sel.data.table, r.m, fast)! }, ...tiersFor(sel.data.table, r.m, fast)]
                .map((x) => ({ model: modelLabel(r), above: x.above, price: x.price as Price }));
        }),
    };
}

export function projects(sel: Selection, name?: string) {
    const g = totals(sel.rows);
    const rows = byCost(groupBy(sel.rows, (r) => r.p)).map(([project, t]) => {
        const own = sel.rows.filter((r) => r.p === project);
        return {
            project, cost: t.cost, share: pctOf(t.cost, g.cost), calls: at(t, T.calls), sessions: t.sessions.size, avgContext: avgContext(t.t),
            model: byCost(groupBy(own, modelLabel))[0]![0], last: span(t).last,
        };
    });
    const chosen = rows.find((p) => p.project === name);
    if (!chosen) return { rows, detail: undefined };
    const own = sel.rows.filter((r) => r.p === name);
    const daily = dayList(sel).map((d) => ({ d, cost: costOf(own.filter((r) => r.d === d)) }));
    return {
        rows,
        detail: {
            ...chosen,
            daily,
            models: byCost(groupBy(own, modelLabel)).map(([model, t]) => ({ model, cost: t.cost })),
            top: sessionGroups(own).slice(0, 3).map(([id, t]) => ({ id, first: span(t).first, cost: t.cost })),
        },
    };
}

export type SessionSort = 'cost' | 'context' | 'recent';

// The context size bucket of a row's mean context, for the cost per context size: an estimate, as calls are not priced one by one
const bucketOf = (r: PricedRow) => {
    const k = CTX_BOUNDS.findIndex((b) => avgContext(r.t) < b);
    return k < 0 ? CTX_BOUNDS.length : k;
};

export function sessions(sel: Selection, sort: SessionSort = 'cost') {
    const notes = new Map<string, { first: string; last: string }>();
    for (const snap of sel.data.snaps) for (const [id, m] of Object.entries(snap.sessions)) if (!notes.has(id)) notes.set(id, m);
    const rows = sessionGroups(sel.rows).map(([id, t]) => {
        const r = sel.rows.find((x) => x.s === id)!;
        const note = notes.get(id);
        return {
            id, project: r.p, machine: r.machine, account: r.accountName,
            first: note?.first ?? span(t).first, last: note?.last ?? span(t).last, // ISO times, or days without the session's notes
            calls: at(t, T.calls), avgContext: avgContext(t.t), maxContext: at(t, T.maxContext), cost: t.cost,
        };
    });
    if (sort === 'context') rows.sort((a, b) => b.avgContext - a.avgContext);
    if (sort === 'recent') rows.sort((a, b) => b.last.localeCompare(a.last));
    const g = totals(sel.rows);
    return {
        rows,
        buckets: CONTEXT_BUCKETS.map((i, k) => ({ calls: at(g, i), cost: costOf(sel.rows.filter((r) => bucketOf(r) === k)) })),
        above200k: above200k(sel.rows),
    };
}

export function attribution(sel: Selection) {
    const g = totals(sel.rows);
    const list = (groups: [string, Totals][]) => groups.map(([name, t]) => ({ name, cost: t.cost, calls: at(t, T.calls), share: pctOf(t.cost, g.cost) }));
    const agents = list(groupsOf(sel.rows, agentOf));
    return {
        total: g.cost,
        agents, // 'main' is the main thread
        subagents: sum(agents.filter((a) => a.name !== 'main').map((a) => a.cost)),
        skills: list(groupsOf(sel.rows, (r) => r.k)),
        mcp: list(groupsOf(sel.rows, (r) => r.x)),
    };
}

// A machine that has not synced for this long is worth a look
export const STALE = 2 * 864e5;

// What the page knows of the archive besides the data: machines only in 2.0's form, and files that did not load
export interface ArchiveStatus {
    old: string[];
    problems: { file: string; kind: string }[];
}

export function machines(sel: Selection, status: ArchiveStatus) {
    const { data, filters } = sel;
    const g = totals(sel.rows);
    const reads = (machine: string) => !filters.account || data.rows.some((r) => r.machine === machine && r.account === filters.account);
    const plan = planOf(sel);
    const rows = data.snaps
        .filter((s) => (!filters.machine?.length || filters.machine.includes(s.machine)) && reads(s.machine))
        .map((s) => {
            const updated = Date.parse(s.updated);
            const age = Number.isNaN(updated) ? undefined : sel.now.getTime() - updated;
            const own = sel.rows.filter((r) => r.machine === s.machine);
            const cost = costOf(own);
            // every account the machine recorded (the account filter's only), with its figures in the choice: costliest first
            const names = new Map(data.rows.filter((r) => r.machine === s.machine && (!filters.account || r.account === filters.account)).map((r) => [r.account, r.accountName]));
            const accounts = [...names].map(([id, name]) => {
                const its = own.filter((r) => r.account === id);
                return { id, name, cost: costOf(its), share: pctOf(costOf(its), cost), calls: sum(its.map((r) => r.t[T.calls]!)) };
            }).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
            return {
                machine: s.machine, updated: s.updated, age, stale: age === undefined || age > STALE, timezone: s.timezone,
                accounts,
                days: new Set(own.map((r) => r.d)).size, // the days it recorded in the choice
                calls: sum(own.map((r) => r.t[T.calls]!)), cost, share: pctOf(cost, g.cost),
            };
        });
    const accounts = [...data.accounts.values()]
        .filter((a) => !filters.account || a.id === filters.account)
        .map((a) => ({ ...a, ...accountPlan(a.id, data.accounts), machines: [...a.machines].sort(), name: a.label,
            multiple: plan.accounts.find((x) => x.id === a.id)?.multiple }))
        .sort((a, b) => a.name.localeCompare(b.name));
    return { rows, accounts, old: status.old, problems: status.problems, unknown: [...data.unknown].sort(), prices: { date: data.table.date, source: data.table.source } };
}

export function limits(sel: Selection) {
    const plan = planOf(sel); // the plan report's figures: its months, every plan's multiple, the paid plans together

    // today's 5-hour windows per account, in hours from local midnight, to the minute
    const clock = localClock(sel.timezone);
    const midnight = hourIndex(sel.today, 0) * 60;
    const nowAt = sel.now.getTime() / 6e4;
    const lanes: { account: string; name: string; blocks: { from: number; to: number; cost: number; calls: number; hits: number; open: boolean }[] }[] = [];
    for (const b of windowsOf(sel)) {
        const from = (wallMinute(clock, b.start) - midnight) / 60, to = (wallMinute(clock, b.end) - midnight) / 60;
        if (from >= 24 || to <= 0) continue;
        let lane = lanes.find((l) => l.account === b.account);
        if (!lane) lanes.push((lane = { account: b.account, name: b.name, blocks: [] }));
        lane.blocks.push({ from, to, cost: b.cost, calls: b.calls, hits: b.hits, open: hoursLeft(b, nowAt) !== undefined });
    }
    lanes.sort((a, b) => a.name.localeCompare(b.name));

    const hits = sel.limits
        .filter((l) => l.status === 'rejected')
        .sort((a, b) => b.ts.localeCompare(a.ts))
        .map((l) => {
            const k = clock(l.ts);
            return { type: l.type, ts: l.ts, d: k.d, time: `${String(k.h).padStart(2, '0')}:${String(k.min).padStart(2, '0')}`, account: l.accountName, machine: l.machine };
        });

    // cost by weekday (Monday first) and hour
    const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
    for (const h of sel.hours) heat[(new Date(h.d + 'T00:00:00Z').getUTCDay() + 6) % 7]![h.h]! += h.cost;
    return { plan, lanes, hits, heat, max: Math.max(0, ...heat.flat()) };
}

// ---------- colors

// Chart colors by model: 2.0's eight keep theirs, the current models follow (Opus 5.6 took what was the first unlisted
// color). Checked with the dataviz palette validator against the page's paper (#FFFFFF light, #181B21 dark): the current
// six and the first unlisted color are apart from each other in both themes (every pair, no hard fail; a few pairs in
// the 6-8 CVD band, which the legend and tooltip names relieve), and every adjacent pair of the whole list clears the
// hard gates; on white, 2.0's green, amber and pink stay below 3:1 as in 2.0, and the unlisted color in dark sits at 2.9:1. Some current colors sit near an old model's; old models
// appear only in old months, and the legend and tooltip name every series.
export const ORDER = [
    'claude-opus-5', 'claude-fable-5-1', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-opus-5-fast',
    'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6',
];
export interface Color {
    light: string;
    dark: string;
}
const pair = (light: string, dark: string): Color => ({ light, dark });
// ORDER's colors, then the one the first model not in it takes
export const PALETTE: Color[] = [
    pair('#2a78d6', '#3987e5'), pair('#eb6834', '#d95926'), pair('#1baf7a', '#199e70'), pair('#eda100', '#c98500'),
    pair('#e87ba4', '#d55181'), pair('#008300', '#008300'), pair('#4a3aa7', '#9085e9'), pair('#e34948', '#e66767'),
    pair('#3693c1', '#48a3d2'), pair('#97271b', '#ab594d'), pair('#6344f8', '#684cff'), pair('#984f92', '#bd0db7'),
    pair('#5e904d', '#5eb03d'), pair('#ee44aa', '#dd66aa'), pair('#0055aa', '#0066aa'),
];
// Any further model
export const GRAY: Color = pair('#7b8291', '#8b93a1');

// The days the records cover, every loaded machine's, whatever the choice; none without a record
export function coverage(data: ViewData): { first: string; last: string } | undefined {
    if (!data.rows.length) return undefined;
    const days = data.rows.map((r) => r.d).sort();
    return { first: days[0]!, last: days.at(-1)! };
}

// An account's, project's or machine's color in the daily chart: the palette's slots in order of the key's cost over
// all the data (`rows`: Selection.data.rows), so a choice never moves a color; past the slots gray. The rest of the
// keys, as one series, are gray and hatched, so they never pass for a gray key.
export function seriesColor(split: Exclude<Split, 'model'>, key: string, rows: PricedRow[]): { color: Color; hatch: boolean } {
    if (key === OTHER) return { color: GRAY, hatch: true };
    const rank = byCost(groupBy(rows, splitKey[split])).findIndex(([k]) => k === key);
    return { color: PALETTE[rank] ?? GRAY, hatch: false };
}

// A fast mode not in ORDER is drawn in its model's color
const FAST = '-fast';
const colorKey = (model: string) => (!ORDER.includes(model) && model.endsWith(FAST) ? model.slice(0, -FAST.length) : model);

// Past the one free color, further unlisted models are gray: a release adds a new model to ORDER, and until then the
// legend and tooltip name it.
// A model's color: its own in ORDER, else the next free one by its place among the unlisted models in `seen`
// (Selection.seen, counted over all the data so a filter never moves a color). Every fast mode is hatched: the charts
// draw it with a diagonal hatch over the color, and the legend shows the hatch too.
export function colorOf(model: string, seen: string[]): { color: Color; hatch: boolean } {
    const key = colorKey(model), hatch = model.endsWith(FAST);
    const i = ORDER.indexOf(key);
    if (i >= 0) return { color: PALETTE[i]!, hatch };
    const k = [...new Set(seen.map(colorKey))].filter((m) => !ORDER.includes(m)).indexOf(key);
    return { color: (k >= 0 && PALETTE[ORDER.length + k]) || GRAY, hatch };
}
