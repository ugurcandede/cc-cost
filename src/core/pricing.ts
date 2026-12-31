// Prices and how a call is priced. No node: imports: this file is embedded into the dashboard as well
// (see dashboard.ts); reading and fetching the price table is in src/archive/prices.ts.

// $ per million tokens: [input, cache write 5m, cache write 1h, cache read, output]
export type Price = readonly [number, number, number, number, number];

// the price for calls whose prompt exceeds `above` tokens
export interface Tier {
    above: number;
    price: Price;
}

export interface PriceTable {
    date: string; // when these prices were read
    source: string; // URL, or 'bundled'
    models: Record<string, Price>;
    fast: Record<string, Price>; // fast mode rates; cache multipliers already applied
    webSearch: number; // $ per search
    overrides?: Record<string, number[]>; // the user's own prices, by model or <model>-fast; kept in pricing.json
    tiers?: Record<string, Tier[]>; // higher prices for long prompts, by model or <model>-fast, ascending by `above`
}

export type ParseResult = { ok: true; table: PriceTable } | { ok: false; reason: 'models' | 'fast' | 'tiers' };

export const PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md';

// Where a table's prices come from, as people read it: the bundled ones in the language's words, a page by its host
export const sourceName = (L: { bundled: string }, source: string) =>
    source === 'bundled' ? L.bundled : /^https?:\/\//.test(source) ? new URL(source).host : source;

const BUNDLED_TIERS: Record<string, Tier[]> = {
    'claude-haiku-5-5': [{ above: 100000, price: [0.5, 0.625, 1, 0.05, 2.5] }],
};

// Fallback when the live page can't be fetched or parsed. Checked against PRICING_URL on 2026-12-31.
export const BUNDLED: PriceTable = {
    date: '2026-12-31',
    source: 'bundled',
    models: {
        'claude-fable-5-2': [8, 10, 16, 0.2, 40],
        'claude-mythos-5-2': [8, 10, 16, 0.2, 40],
        'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
        'claude-mythos-5-1': [10, 12.5, 20, 0.25, 50],
        'claude-fable-5': [10, 12.5, 20, 1, 50],
        'claude-mythos-5': [10, 12.5, 20, 1, 50],
        'claude-opus-5-6': [4, 5, 8, 0.2, 20],
        'claude-opus-5-5': [4, 5, 8, 0.2, 20],
        'claude-opus-5': [5, 6.25, 10, 0.5, 25],
        'claude-opus-4-8': [5, 6.25, 10, 0.5, 25],
        'claude-opus-4-7': [5, 6.25, 10, 0.5, 25],
        'claude-opus-4-6': [5, 6.25, 10, 0.5, 25],
        'claude-opus-4-5': [5, 6.25, 10, 0.5, 25],
        'claude-opus-4-1': [15, 18.75, 30, 1.5, 75],
        'claude-opus-4': [15, 18.75, 30, 1.5, 75],
        'claude-sonnet-5-6': [2, 2.5, 4, 0.1, 10],
        'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10],
        'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
        'claude-sonnet-4-6': [3, 3.75, 6, 0.3, 15],
        'claude-sonnet-4-5': [3, 3.75, 6, 0.3, 15],
        'claude-sonnet-4': [3, 3.75, 6, 0.3, 15],
        'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
        'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5],
        'claude-3-5-haiku': [0.8, 1, 1.6, 0.08, 4],
    },
    fast: {
        'claude-fable-5-2': [16, 20, 32, 0.4, 80],
        'claude-mythos-5-2': [16, 20, 32, 0.4, 80],
        'claude-opus-5-6': [8, 10, 16, 0.4, 40],
        'claude-opus-5-5': [8, 10, 16, 0.4, 40],
        'claude-opus-5': [10, 12.5, 20, 1, 50],
        'claude-opus-4-8': [10, 12.5, 20, 1, 50],
    },
    webSearch: 0.01,
    tiers: BUNDLED_TIERS,
};

export const normModel = (m: string) => m.replace(/\[1m\]$/, '').replace(/-20\d{6}$/, '');

// "Claude Opus 4.8" -> claude-opus-4-8, "Claude Haiku 3.5 (retired...)" -> claude-3-5-haiku
export function modelId(name: string): string | undefined {
    const clean = name.replace(/<[^>]*>/g, '').replace(/\(.*$/, '').trim().toLowerCase();
    const m = clean.match(/^claude ([a-z]+) (\d+)(?:\.(\d+))?$/);
    if (!m) return undefined;
    const [, family, major, minor] = m;
    const ver = minor ? `${major}-${minor}` : major;
    return Number(major) < 4 ? `claude-${ver}-${family}` : `claude-${family}-${ver}`;
}

// "$5 / MTok", "$16 USD / MTok"
const money = (cell: string) => {
    const m = cell.match(/\$([\d.,]+)\s*(?:USD\s*)?\/\s*MTok/);
    return m ? Number(m[1]!.replace(/,/g, '')) : NaN;
};

function section(md: string, heading: RegExp): string {
    const start = md.search(heading);
    if (start < 0) return '';
    const rest = md.slice(start + 1);
    const end = rest.search(/\n#{2,3} /);
    return end < 0 ? rest : rest.slice(0, end);
}

function tableRows(text: string): string[][] {
    return text
        .split('\n')
        .filter((l) => l.trim().startsWith('|'))
        .map((l) => l.trim().slice(1, -1).split('|').map((c) => c.trim()));
}

// A token count: "100,000", "100000", "100K", "1M", "1.5M"
const N = String.raw`(\d[\d.,]*[km]?)`;
// The whole of a parenthetical that names a token range; group 1 is set for "up to", one of 2, 3, 5, 7 otherwise
const RANGE = new RegExp(
    String.raw`^\s*(?:for prompts )?(?:up to ${N}|over ${N}|${N} to ${N}|${N}–${N}|between ${N} and ${N}) tokens\s*$`, 'i');
const count = (n: string) => Math.round(Number(n.replace(/,/g, '').replace(/[km]$/i, '')) * (/k$/i.test(n) ? 1e3 : /m$/i.test(n) ? 1e6 : 1));

// The prompt size a row's price applies above, and for a range the size it ends at (Infinity otherwise), from its
// first cell's parenthetical, e.g. "Claude Haiku 5.5 (for prompts over 100,000 tokens)": 0 for an ordinary or
// "up to" row, NaN when a parenthetical that mentions tokens or prompts is not wholly one known range, or is a range
// that does not end above its start. Link targets and bare URLs are not wording: a link to a page about tokens
// must not reject the page.
function threshold(cell: string): [number, number] {
    const text = cell.replace(/<[^>]*>/g, '').replace(/\]\([^)]*\)/g, ']').replace(/https?:\/\/\S+/g, '');
    const paren = (text.match(/\(.*$/)?.[0] ?? '').slice(1).replace(/\)\s*$/, '');
    if (!/token|prompt/i.test(paren)) return [0, Infinity];
    const m = paren.match(RANGE);
    if (!m) return [NaN, Infinity];
    if (m[1]) return [0, Infinity];
    if (m[2]) return [count(m[2]), Infinity];
    const from = count(m[3] ?? m[5] ?? m[7]!), to = count(m[4] ?? m[6] ?? m[8]!);
    return to > from ? [from, to] : [NaN, Infinity];
}

// prices of each key by the threshold they apply above
type ByThreshold = Record<string, Map<number, Price>>;

// A range's price stops where the key's next tier starts; without that tier, prompts above the range would be
// billed at the range price. [key, end] of every range row.
const closed = (rows: ByThreshold, ends: [string, number][]) => ends.every(([key, end]) => rows[key]!.has(end));

// false when the page is ambiguous: a range not known here, or one key and threshold at two prices
function put(rows: ByThreshold, key: string, above: number, price: Price): boolean {
    const had = (rows[key] ??= new Map()).get(above);
    rows[key].set(above, price);
    return !Number.isNaN(above) && (!had || had.every((x, i) => x === price[i]));
}

// a key's lowest threshold is its ordinary price, the others are its tiers
function split(rows: ByThreshold, prices: Record<string, Price>, tiers: Record<string, Tier[]>, suffix: string) {
    for (const [id, byAbove] of Object.entries(rows)) {
        const [first, ...rest] = [...byAbove].sort(([a], [b]) => a - b).map(([above, price]) => ({ above, price }));
        prices[id] = first!.price;
        if (rest.length) tiers[id + suffix] = rest;
    }
}

export function parsePricingPage(md: string, date: string): ParseResult {
    const std: ByThreshold = {}, stdEnds: [string, number][] = [];
    for (const cells of tableRows(section(md, /^## Model pricing/m))) {
        const id = cells.length === 6 && modelId(cells[0]!);
        const v = cells.slice(1).map(money) as unknown as Price;
        if (!id || !v.every(Number.isFinite)) continue;
        const [above, end] = threshold(cells[0]!);
        if (!put(std, id, above, v)) return { ok: false, reason: 'tiers' };
        if (end < Infinity) stdEnds.push([id, end]);
    }
    if (!closed(std, stdEnds)) return { ok: false, reason: 'tiers' };
    const models: Record<string, Price> = {}, tiers: Record<string, Tier[]> = {};
    split(std, models, tiers, '');
    // A page redesign that breaks the table shouldn't silently leave us with a handful of models.
    if (Object.keys(models).length < 5) return { ok: false, reason: 'models' };

    const fastText = section(md, /^### Fast mode pricing/m);
    const fastRows: ByThreshold = {}, fastEnds: [string, number][] = [];
    for (const cells of tableRows(fastText)) {
        if (cells.length !== 3) continue;
        const input = money(cells[1]!), output = money(cells[2]!);
        if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
        const [above, end] = threshold(cells[0]!);
        for (const name of cells[0]!.split(' / ')) {
            // cache multipliers apply on top of the fast input rate, same ratios as the base model at that threshold
            const id = modelId(name), base = id && models[id] && (std[id]!.get(above) ?? models[id]);
            if (!base) continue;
            const v: Price = [input, (base[1] * input) / base[0], (base[2] * input) / base[0], (base[3] * input) / base[0], output];
            if (!put(fastRows, id, above, v)) return { ok: false, reason: 'tiers' };
            if (end < Infinity) fastEnds.push([id, end]);
        }
    }
    if (!closed(fastRows, fastEnds)) return { ok: false, reason: 'tiers' };
    const fast: Record<string, Price> = {};
    split(fastRows, fast, tiers, '-fast');
    if (fastText && !Object.keys(fast).length) return { ok: false, reason: 'fast' };

    const search = md.match(/\$([\d.]+)\s*(?:USD\s*)?per 1,000 searches/);
    const webSearch = search ? Number(search[1]) / 1000 : BUNDLED.webSearch;
    return { ok: true, table: { date, source: PRICING_URL, models, fast, webSearch, tiers } };
}

// Live prices over bundled ones: the page drops retired models, old usage still needs them.
// A table without `tiers` was written before tiers existed and may hold a tiered model at any tier's price
// (2.0 kept the last row): such keys take their bundled price and tiers.
export function withFallback(t: PriceTable): PriceTable {
    const pre = !t.tiers;
    const out = { models: { ...BUNDLED.models, ...t.models }, fast: { ...BUNDLED.fast, ...t.fast } };
    const tiers: Record<string, Tier[]> = {};
    for (const [kind, suffix] of [['models', ''], ['fast', '-fast']] as const) {
        for (const [m, price] of Object.entries(BUNDLED[kind])) {
            const list = BUNDLED_TIERS[m + suffix];
            if (!list) continue;
            if (pre) out[kind][m] = price;
            // otherwise bundled tiers only for a model the table lacks: a model it lists without tiers has none
            if (pre || !t[kind]?.[m]) tiers[m + suffix] = list;
        }
    }
    return { ...t, ...out, tiers: { ...tiers, ...t.tiers } };
}

// pricing.json as read: the table it holds, or, written by hand, only overrides over the bundled table
export const storedTable = (stored?: Partial<PriceTable> | null): PriceTable =>
    withFallback(stored?.models ? (stored as PriceTable) : { ...BUNDLED, ...(stored?.overrides && { overrides: stored.overrides }) });

// the user's price for a model or <model>-fast; anything but five numbers is ignored
function override(table: PriceTable, key: string): Price | undefined {
    const own = table.overrides?.[key];
    return own?.length === 5 ? (own as unknown as Price) : undefined;
}

export function priceFor(table: PriceTable, model: string, fast: boolean): Price | undefined {
    return override(table, fast ? `${model}-fast` : model) ?? (fast ? table.fast[model] : table.models[model]);
}

// The tiers of a model, or of its fast mode; none when the key has an override, which prices all of its tokens.
export function tiersFor(table: PriceTable, model: string, fast: boolean): Tier[] {
    const key = fast ? `${model}-fast` : model;
    return override(table, key) ? [] : (table.tiers?.[key] ?? []);
}

// every tiered key and its thresholds, ascending
export const tierThresholds = (table: PriceTable): Record<string, number[]> =>
    Object.fromEntries(Object.entries(table.tiers ?? {}).map(([key, list]) => [key, list.map((tier) => tier.above)]));

// ---------- the stored table the readers take

const DAY = 24 * 3600 * 1000;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

// When a table was read; a date that does not parse is older than any that does
export const tableTime = (t: { date?: unknown }) => {
    const n = Date.parse(t.date as string);
    return Number.isNaN(n) ? -Infinity : n;
};

// The newest of the stored tables (each machine's prices file, 2.0's pricing.json), the first of equally new ones.
// One dated more than a day ahead is from a wrong clock: it would stop fetching for everyone, so it is ignored.
export function newestTable(candidates: unknown[], now: Date): PriceTable | undefined {
    let best: Obj | undefined;
    for (const t of candidates)
        if (isObj(t) && isObj(t.models) && typeof t.date === 'string' && tableTime(t) - now.getTime() <= DAY && (!best || tableTime(t) > tableTime(best)))
            best = t;
    return best as PriceTable | undefined;
}

// The user's prices laid over a table, in place of any the table carried. `source` is what holds them (pricing.cc-cost,
// or 2.0's pricing.json): undefined when there is none; anything but an object whose overrides are an object or
// absent is bad, and none are used.
export function withOverrides(table: PriceTable, source: unknown): { table: PriceTable; badOverrides?: true } {
    const { overrides: _, ...rest } = table;
    const overrides = isObj(source) ? source.overrides : source;
    if (isObj(overrides)) return { table: { ...rest, overrides: overrides as Record<string, number[]> } };
    return overrides === undefined ? { table: rest } : { table: rest, badOverrides: true };
}

// The table a reader prices with when it fetches nothing: the newest stored one, else bundled prices, with the user's
export const chooseTable = (candidates: unknown[], overrides: unknown, now: Date) => withOverrides(storedTable(newestTable(candidates, now)), overrides);
