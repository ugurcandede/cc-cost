import { PLAN_NAMES } from './plans.ts';
import { priceFor, tiersFor, type Price, type PriceTable } from './pricing.ts';
import { T, T_LEN, UNKNOWN, type AccountMeta, type HourRow, type LimitEvent, type Row, type Snapshot } from './types.ts';

// Pricing, filters and totals. No node: imports: this file is embedded into the dashboard as well
// (see dashboard.ts), which prices the snapshots with the same code as the terminal reports.

// Local date, hour and minute of an ISO timestamp in a zone
export function localClock(timezone: string) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    return (iso: string) => {
        const p: Record<string, string> = {};
        for (const part of fmt.formatToParts(new Date(iso))) p[part.type] = part.value;
        return { d: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour), min: Number(p.minute) };
    };
}

// A call at epoch milliseconds `ms`, added to a row's minute sets (HourRow.um)
export function addMinute(um: [number, string][], ms: number) {
    const hour = Math.floor(ms / 36e5), i = Math.floor(ms / 6e4) % 60, at = 14 - (i >> 2);
    let pair = um.find((p) => p[0] === hour);
    if (!pair) {
        um.push((pair = [hour, '0'.repeat(15)]));
        um.sort((a, b) => a[0] - b[0]);
    }
    pair[1] = pair[1].slice(0, at) + (parseInt(pair[1][at]!, 16) | (1 << (i & 3))).toString(16) + pair[1].slice(at + 1);
}

// The UTC epoch minutes (epoch ms / 60,000) a row's minute sets hold, ascending
export const minutesOf = (um: [number, string][]) =>
    um.flatMap(([hour, set]) => Array.from({ length: 60 }, (_, i) => i).filter((i) => (parseInt(set[14 - (i >> 2)]!, 16) >> (i & 3)) & 1).map((i) => hour * 60 + i));

// $ per part: input, cache write, cache read, output, web search
export type Cost = [number, number, number, number, number];

// account: the account id, or UNKNOWN for rows from before accounts were told apart that the user has
// not given to one; accountName: what reports show for it
interface Owned {
    machine: string;
    account: string;
    accountName: string;
}

export interface PricedRow extends Row, Owned {
    c: Cost;
    cost: number;
}

export interface PricedHour extends HourRow, Owned {
    cost: number;
}

export interface MachineLimit extends LimitEvent, Owned {}

// An account as reports see it: what the machines that read it say about it, and which machines those are
export interface Account extends AccountMeta {
    id: string;
    label: string;
    machines: string[];
}

export const accountLabel = (id: string, meta?: AccountMeta) =>
    id === UNKNOWN ? UNKNOWN : meta?.name || meta?.folder?.replace(/^\./, '') || id;

// Every snapshot's account notes, the most recently updated machine winning where two disagree (a 2.0 header without
// a date counts as the oldest)
export function accountsOf(snaps: Snapshot[]): Map<string, Account> {
    const out = new Map<string, Account>();
    for (const snap of [...snaps].sort((a, b) => (a.updated ?? '').localeCompare(b.updated ?? '')))
        for (const [id, meta] of Object.entries(snap.accounts ?? {})) {
            const seen = out.get(id);
            const merged = { ...seen, ...meta };
            out.set(id, { ...merged, id, label: accountLabel(id, merged), machines: [...new Set([...(seen?.machines ?? []), snap.machine])] });
        }
    // Reports group by the name shown, so two accounts must never share one: unnamed folders often do
    // (.claude on two machines). The plan, else the id, tells them apart.
    const byLabel = new Map<string, Account[]>();
    for (const a of out.values()) byLabel.set(a.label, [...(byLabel.get(a.label) ?? []), a]);
    for (const same of byLabel.values())
        if (same.length > 1) for (const a of same) a.label += ` (${(a.plan && Object.hasOwn(PLAN_NAMES, a.plan) && PLAN_NAMES[a.plan]) || a.id.slice(0, 7)})`;
    return out;
}

export const modelLabel = (r: { m: string; f?: 1 }) => (r.f ? `${r.m}-fast` : r.m);
export const agentOf = (r: Row) => r.a ?? 'main';

const n = (t: number[], i: number) => t[i] ?? 0;

// Tokens of a tier bucket (hi counters, same order as t[0..4]) at that tier's price
interface Bucket {
    hi: number[];
    price: Price;
}

// A token type's $ (times 1e6): the buckets' tokens at their tier, the rest at the ordinary price. Never below
// zero: a damaged row whose buckets exceed its counters prices only the buckets.
// i is both the position in t and in a Price, which list token types in the same order.
const part = (t: number[], p: Price, buckets: Bucket[], i: number) =>
    Math.max(0, n(t, i) - buckets.reduce((s, b) => s + n(b.hi, i), 0)) * p[i]! + buckets.reduce((s, b) => s + n(b.hi, i) * b.price[i]!, 0);

export function costOf(t: number[], p: Price, webSearch: number, buckets: Bucket[] = []): Cost {
    return [
        part(t, p, buckets, T.input) / 1e6,
        (part(t, p, buckets, T.write5m) + part(t, p, buckets, T.write1h)) / 1e6,
        part(t, p, buckets, T.read) / 1e6,
        part(t, p, buckets, T.output) / 1e6,
        n(t, T.webSearch) * webSearch,
    ];
}

// A row's hi buckets at the tier with their threshold; if the threshold moved, the highest tier below it; if none,
// the bucket is left out and its tokens keep the ordinary price.
export function bucketsOf(table: PriceTable, r: { m: string; f?: 1; hi?: Record<string, number[]> }): Bucket[] {
    const tiers = tiersFor(table, r.m, !!r.f);
    return Object.entries(r.hi ?? {}).flatMap(([threshold, hi]) => {
        const above = Number(threshold);
        const tier = tiers.find((x) => x.above === above) ?? tiers.findLast((x) => x.above < above);
        return tier ? [{ hi, price: tier.price }] : [];
    });
}

const sum = (c: Cost) => c[0] + c[1] + c[2] + c[3] + c[4];

export function priceRows(snaps: Snapshot[], table: PriceTable) {
    const rows: PricedRow[] = [];
    const hours: PricedHour[] = [];
    const limits = new Map<string, MachineLimit>();
    const unknown = new Set<string>();
    const accounts = accountsOf(snaps);
    for (const snap of snaps) {
        // Rows without an account belong to the one this machine's user chose for them, if any
        const owner = (ac?: string) => {
            const account = ac ?? snap.unassigned ?? UNKNOWN;
            return { machine: snap.machine, account, accountName: accounts.get(account)?.label ?? accountLabel(account) };
        };
        for (const r of snap.rows) {
            const p = priceFor(table, r.m, !!r.f);
            if (!p) {
                unknown.add(modelLabel(r));
                continue;
            }
            const c = costOf(r.t, p, table.webSearch, bucketsOf(table, r));
            rows.push({ ...r, ...owner(r.ac), c, cost: sum(c) });
        }
        for (const h of snap.hourly) {
            const p = priceFor(table, h.m, !!h.f);
            if (p) hours.push({ ...h, ...owner(h.ac), cost: sum(costOf(h.t, p, table.webSearch, bucketsOf(table, h))) });
        }
        for (const l of snap.limits) {
            // one limit period of one account, as the scan keys it: several machines may have seen it; the earliest counts
            const ml = { ...l, ...owner(l.ac) }, key = `${ml.account}|${l.type}|${l.status}|${l.resetsAt ?? l.ts}`;
            const seen = limits.get(key);
            if (!seen || ml.ts < seen.ts) limits.set(key, ml);
        }
    }
    return { rows, hours, limits: [...limits.values()], unknown, accounts };
}

// What the same tokens would cost on another model at standard speed: a rough comparison at its ordinary price,
// ignoring tiers
export function repriceAs(rows: PricedRow[], table: PriceTable, model: string): number | undefined {
    const p = table.models[model];
    return p && rows.reduce((acc, r) => acc + sum(costOf(r.t, p, table.webSearch)), 0);
}

export interface Filter {
    since?: string;
    until?: string;
    machine?: string[];
    account?: string[];
    project?: string[];
    model?: string[];
    session?: string[];
    agent?: string[];
    skill?: string[];
    mcp?: string[];
}

// Name filters match case-insensitive substrings ("opus" -> every Opus model); sessions match by id prefix.
export const matches = (wanted: string[] | undefined, value: string) =>
    !wanted?.length || wanted.some((w) => value.toLowerCase().includes(w.toLowerCase()));

export function applyFilter(rows: PricedRow[], f: Filter): PricedRow[] {
    return rows.filter(
        (r) =>
            (!f.since || r.d >= f.since) &&
            (!f.until || r.d <= f.until) &&
            matches(f.machine, r.machine) &&
            matches(f.account, r.accountName) &&
            matches(f.project, r.p) &&
            matches(f.model, modelLabel(r)) &&
            (!f.session?.length || f.session.some((s) => r.s.startsWith(s))) &&
            matches(f.agent, agentOf(r)) &&
            matches(f.skill, r.k ?? '') &&
            matches(f.mcp, r.x ?? ''),
    );
}

// Hourly data has no project, session or attribution; only these filters apply to it.
export const hourFilterable = (f: Filter) => !f.project?.length && !f.session?.length && !f.agent?.length && !f.skill?.length && !f.mcp?.length;

export function applyHourFilter(hours: PricedHour[], f: Filter): PricedHour[] {
    return hours.filter(
        (h) =>
            (!f.since || h.d >= f.since) &&
            (!f.until || h.d <= f.until) &&
            matches(f.machine, h.machine) &&
            matches(f.account, h.accountName) &&
            matches(f.model, modelLabel(h)),
    );
}

export interface Totals {
    cost: number;
    c: Cost;
    t: number[];
    sessions: Set<string>;
    days: Set<string>;
    machines: Set<string>;
}

const emptyTotals = (): Totals => ({
    cost: 0, c: [0, 0, 0, 0, 0], t: new Array(T_LEN).fill(0), sessions: new Set(), days: new Set(), machines: new Set(),
});

function add(acc: Totals, r: PricedRow) {
    acc.cost += r.cost;
    for (let i = 0; i < 5; i++) acc.c[i]! += r.c[i]!;
    for (let i = 0; i < T_LEN; i++) acc.t[i] = i === T.maxContext ? Math.max(acc.t[i]!, n(r.t, i)) : acc.t[i]! + n(r.t, i);
    acc.sessions.add(r.s);
    acc.days.add(r.d);
    acc.machines.add(r.machine);
}

export function totals(rows: PricedRow[]): Totals {
    const acc = emptyTotals();
    for (const r of rows) add(acc, r);
    return acc;
}

export function groupBy(rows: PricedRow[], key: (r: PricedRow) => string): Map<string, Totals> {
    const out = new Map<string, Totals>();
    for (const r of rows) {
        const k = key(r);
        let acc = out.get(k);
        if (!acc) out.set(k, (acc = emptyTotals()));
        add(acc, r);
    }
    return out;
}

export const byCost = (m: Map<string, Totals>) => [...m].sort((a, b) => b[1].cost - a[1].cost);

// Monday of the ISO week containing the date
export function weekOf(date: string): string {
    const t = new Date(date + 'T00:00:00Z');
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return t.toISOString().slice(0, 10);
}

export const contextTokens = (t: number[]) => n(t, T.input) + n(t, T.write5m) + n(t, T.write1h) + n(t, T.read);

// Mean context per call: every call re-reads its whole prompt, which is what drives cache-read cost.
export const avgContext = (t: number[]) => (n(t, T.calls) ? contextTokens(t) / n(t, T.calls) : 0);

// Share of prompt tokens served from cache
export const cacheHitRatio = (t: number[]) => (contextTokens(t) ? n(t, T.read) / contextTokens(t) : 0);

// Calendar days from `from` to `to`, inclusive
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
