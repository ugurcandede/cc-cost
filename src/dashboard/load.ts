// The page's data. Every archive file is a script that calls ccCost(path, value) (core/container.ts): the page adds a
// <script src> for each, the one way a page opened from disk can read a file beside it, and it works the same over
// HTTP. Each value is then read as the CLI reads the file's text, with core's decode and shape checks, so a file whose
// declared path is not the one asked for is refused the same way.

import { wrap } from '../core/container.ts';
import { ArchiveError, INDEX, OVERRIDES, asHeader, asMonth, decode, headerPath, monthPath, pricesPath, validMachine, type Index } from '../core/files.ts';
import { join, onePerId } from '../core/months.ts';
import { chooseTable, type PriceTable } from '../core/pricing.ts';
import type { Snapshot } from '../core/types.ts';
import type { ArchiveStatus } from '../core/view.ts';

// What the loader needs of the window: where ccCost goes, which script is running when it is called, and its URL
export interface LoadWindow {
    ccCost?: (path: unknown, value: unknown) => void;
    document: { readonly currentScript: { getAttribute(name: string): string | null } | null };
    URL: new (url: string, base: string) => { href: string };
}

export interface LoadEnv {
    base: string; // the page's address: the data files are beside it
    http: boolean; // served: every address carries ?t=, so a reload never shows a cached file
    now: Date;
    win: LoadWindow;
    addScript(src: string): Promise<void>; // adds a <script src>: resolves once it ran, rejects when it did not load
}

export interface Problem {
    file: string;
    kind: 'missing' | 'damaged' | 'path' | 'shape';
}

export interface Loaded extends ArchiveStatus {
    snaps: Snapshot[];
    prices: PriceTable; // the newest stored table, with the user's own prices
    problems: Problem[];
    badOverrides?: true; // pricing.cc-cost is there and does not read
    failed?: true; // the list of machines did not load (the browser may not read the folder at all), or loading failed
}

// Nothing to show: the page says what to do and offers to try again
export const failedLoad = (now: Date): Loaded => ({ snaps: [], prices: chooseTable([], undefined, now).table, old: [], problems: [], failed: true });

type Got<T> = { value: T; kind?: undefined } | { value?: undefined; kind: Problem['kind'] };

const names = (v: unknown) => [...new Set(Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string' && validMachine(m)) : [])];

function asIndex(file: string, v: unknown): Index {
    const o = v as Partial<Record<keyof Index, unknown>> | null;
    if (!Array.isArray(o?.machines)) throw new ArchiveError('shape', { file });
    return { machines: names(o.machines), old: names(o.old) };
}

export async function loadData(env: LoadEnv): Promise<Loaded> {
    const { win, now } = env;
    // Each call by the address of the script that made it: files load side by side, and one may declare another's path
    const calls = new Map<string, string>();
    win.ccCost = (path, value) => calls.set(win.document.currentScript?.getAttribute('src') ?? '', wrap(path as string, value));

    const stamp = env.http ? `?t=${now.getTime()}` : '';
    const get = async <T>(file: string, as: (file: string, v: unknown) => T): Promise<Got<T>> => {
        const src = new win.URL(file.split('/').map(encodeURIComponent).join('/') + stamp, env.base).href;
        try {
            await env.addScript(src);
        } catch {
            return { kind: 'missing' };
        }
        const text = calls.get(src) ?? '';
        calls.delete(src);
        try {
            return { value: as(file, decode(file, text)) };
        } catch (e) {
            return { kind: (e as ArchiveError).kind as Problem['kind'] };
        }
    };
    const problems: Problem[] = [];
    const note = (file: string, got: Got<unknown>) => got.kind && problems.push({ file, kind: got.kind });
    const any = (_: string, v: unknown) => v;

    const index = await get(INDEX, asIndex);
    if (index.kind === 'missing') return failedLoad(now);
    note(INDEX, index);
    const { machines, old } = index.value ?? { machines: [], old: [] };

    const heads = await Promise.all(machines.map((m) => Promise.all([get(headerPath(m), (f, v) => asHeader(f, v, m)), get(pricesPath(m), any)])));
    const tables: unknown[] = [];
    heads.forEach(([header, prices], i) => {
        note(headerPath(machines[i]!), header);
        // a machine that never fetched prices has no price file
        if (prices.kind !== 'missing') note(pricesPath(machines[i]!), prices);
        tables.push(prices.value);
    });

    const reads = heads.map(([{ value: h }]) => h && h.months.map((m) => get(monthPath(h.machine, m), asMonth)));
    // pricing.cc-cost is asked for unless every machine's header reads and says the folder had none when it synced (a
    // file added by hand since shows after the next sync); an older header, without the field, asks for it
    const skip = machines.length > 0 && heads.every(([h]) => h.value?.pricing === false);
    const overrides: Promise<Got<unknown>> = skip ? Promise.resolve({ kind: 'missing' }) : get(OVERRIDES, any);
    const loaded: Snapshot[] = [];
    for (const [i, [{ value: h }]] of heads.entries()) {
        if (!h) continue;
        const months = await Promise.all(reads[i]!);
        months.forEach((got, j) => note(monthPath(h.machine, h.months[j]!), got));
        // as the CLI reads it: a month not there is left out; one that does not read leaves the machine out
        if (months.every((got) => !got.kind || got.kind === 'missing')) loaded.push(join(h, months.flatMap((got) => (got.value ? [got.value] : []))));
    }
    const own = await overrides;
    const { table, badOverrides } = chooseTable(tables, own.kind === 'missing' ? undefined : own.kind ? null : own.value, now);

    const snaps = onePerId(loaded);
    return { snaps, prices: table, ...(badOverrides && { badOverrides }), old, problems };
}
