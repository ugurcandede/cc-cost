// The price table: each machine keeps the one it fetched in its own prices file, so no shared file is rewritten
// daily; readers take the newest among all machines and fetch the page when that is a day old. The user's prices
// are in pricing.cc-cost, written by hand.

import { PRICING_URL, newestTable, parsePricingPage, storedTable, tableTime, withFallback, withOverrides, type PriceTable } from '../core/pricing.ts';
import { OLD_PRICING, OVERRIDES, decode, encode, pricesPath } from './files.ts';

const DAY = 24 * 3600 * 1000;

export async function fetchPage(url: string): Promise<string> {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
}

export interface PricesResult {
    table: PriceTable;
    note?: 'offline' | 'fetch' | 'models' | 'fast' | 'tiers'; // why live prices were not used
    detail?: string; // the fetch's error
    badOverrides?: true;
    write?: Map<string, string>; // the own machine's prices file
    carry?: Map<string, string>; // 2.0's table and prices, copied for the page: written by a sync only
}

export interface PricesOptions {
    machine: string;
    now: Date;
    offline?: boolean;
    refresh?: boolean;
    url?: string;
    fetch?: (url: string) => Promise<string>;
}

const BAD = Symbol('bad');

// A file's value; `failed` when it does not read
function read(text: string | undefined, parse: (text: string) => unknown, failed?: typeof BAD): unknown {
    if (text === undefined) return undefined;
    try {
        return parse(text);
    } catch {
        return failed;
    }
}

// Every machine's prices file that reads
function priceFiles(files: Map<string, string>): unknown[] {
    const found: unknown[] = [];
    for (const [file, text] of files) {
        const parts = file.split('/');
        if (parts.length === 3 && file === pricesPath(parts[1]!)) found.push(read(text, (t) => decode(file, t)));
    }
    return found;
}

async function choose(stored: PriceTable | undefined, opts: PricesOptions): Promise<Omit<PricesResult, 'badOverrides'>> {
    const { machine, now, offline, refresh, url = PRICING_URL, fetch = fetchPage } = opts;
    const table = storedTable(stored);
    const fresh = stored !== undefined && now.getTime() - tableTime(stored) < DAY;
    if (fresh && (!refresh || offline)) return { table };
    if (offline) return { table, note: 'offline' };
    let text;
    try {
        text = await fetch(url);
    } catch (e) {
        return { table, note: 'fetch', detail: (e as Error).message };
    }
    const live = parsePricingPage(text, now.toISOString());
    if (!live.ok) return { table, note: live.reason };
    const file = pricesPath(machine);
    return { table: withFallback(live.table), write: new Map([[file, encode(file, live.table)]]) };
}

// User prices worth keeping: a plain object with at least one
export const nonEmpty = (v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length ? (v as Record<string, number[]>) : undefined;

// What a sync copies from 2.0's pricing.json for the page, which reads no pricing.json, so that it prices as the CLI:
// its table as this machine's prices file while it is the newest, with its own date and source (so a newer page is
// still fetched when due), unless a page was just fetched or the file already holds it; its overrides as
// pricing.cc-cost whenever that is missing, since the CLI applies pricing.json's then
function carry(old: unknown, newest: PriceTable | undefined, files: Map<string, string>, opts: PricesOptions, fetched: boolean) {
    const out = new Map<string, string>();
    // as new as any machine's table counts: after a carry this machine's file has pricing.json's date
    const table = newestTable([old], opts.now);
    if (table && tableTime(table) === tableTime(newest!) && !fetched) {
        const { overrides: _, ...rest } = table;
        const file = pricesPath(opts.machine), text = encode(file, rest);
        if (files.get(file) !== text) out.set(file, text);
    }
    const own = nonEmpty((old as { overrides?: unknown } | null | undefined)?.overrides);
    if (own && !files.has(OVERRIDES)) out.set(OVERRIDES, encode(OVERRIDES, { overrides: own }));
    return out.size ? out : undefined;
}

// The newest table any machine fetched, 2.0's pricing.json counting too, fetched again when a day old; then the user's
// prices: pricing.cc-cost's once it exists (damaged, they are bad), else pricing.json's
export async function loadPrices(files: Map<string, string>, opts: PricesOptions): Promise<PricesResult> {
    const old = read(files.get(OLD_PRICING), JSON.parse);
    const newest = newestTable([...priceFiles(files), old], opts.now);
    const result = await choose(newest, opts);
    const ownText = files.get(OVERRIDES);
    const source = ownText === undefined ? old : read(ownText, (t) => decode(OVERRIDES, t), BAD);
    const carried = carry(old, newest, files, opts, !!result.write);
    return { ...result, ...withOverrides(result.table, source), ...(carried && { carry: carried }) };
}
