// A machine's archive merged with a scan, and the files it turns into.

import { localClock } from '../core/aggregate.ts';
import { EXT } from '../core/container.ts';
import { emptySnapshot, isLegacy, split } from '../core/months.ts';
import { LOGINS_KEPT, type AccountMeta, type HourRow, type LimitEvent, type Login, type MonthFile, type Snapshot } from '../core/types.ts';
import { INDEX, OLD_PRICING, copyOf, encode, headerPath, monthPath, validMachine, type Index } from './files.ts';

export type Scanned = MonthFile;

export interface Meta {
    machine: string;
    id: string;
    timezone: string;
    accounts?: Record<string, AccountMeta>;
    unassigned?: string;
    plan?: string;
    logins?: Record<string, Login[]>; // joined with the stored ones
    pricing?: boolean; // whether the data folder holds pricing.cc-cost once this run is done
    now: Date;
}

// Two histories of logins as one: per folder, each login once, by time, the newest LOGINS_KEPT
export function joinLogins(a: Record<string, Login[]> = {}, b: Record<string, Login[]> = {}): Record<string, Login[]> {
    const out: Record<string, Login[]> = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const seen = new Map([...(a[key] ?? []), ...(b[key] ?? [])].map((l) => [`${l.at}\0${l.account}`, l]));
        out[key] = [...seen.values()].sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).slice(-LOGINS_KEPT);
    }
    return out;
}

// A limit period hit, however often it was retried within it
export const limitKey = (l: LimitEvent) => `${l.ac}|${l.type}|${l.status}|${l.resetsAt ?? l.ts}`;

// A scanned day replaces the stored one only when all of its transcripts must still be on disk,
// i.e. it is newer than `safeFrom`. Older scanned days can be partial (short sessions of that day
// already cleaned up, a long session reaching into it still there), so they only fill gaps.
// meta.accounts describes the accounts read now; ones read before keep their entry, since archived rows
// still point at them.
export function merge(prev: Snapshot | undefined, scan: Scanned, safeFrom: string, meta: Meta): Snapshot {
    const old = prev ?? emptySnapshot(meta.machine, meta.timezone);
    const stored = new Set(old.rows.map((r) => r.d));
    const take = new Set([...scan.rows, ...scan.hourly].map((r) => r.d).filter((d) => d >= safeFrom || !stored.has(d)));

    const sessions = { ...old.sessions };
    for (const [id, s] of Object.entries(scan.sessions)) {
        const was = sessions[id];
        sessions[id] = was ? { p: s.p, first: s.first < was.first ? s.first : was.first, last: s.last > was.last ? s.last : was.last } : s;
    }
    const logins = joinLogins(old.logins, meta.logins);
    const limits = new Map<string, LimitEvent>();
    // Like rows, a replaced day's limit events come from the scan only.
    const day = localClock(meta.timezone);
    for (const l of [...old.limits.filter((x) => !take.has(day(x.ts).d)), ...scan.limits]) {
        const key = limitKey(l);
        const seen = limits.get(key);
        if (!seen || l.ts < seen.ts) limits.set(key, l);
    }

    return {
        schema: 4,
        machine: meta.machine,
        updated: meta.now.toISOString(),
        timezone: meta.timezone,
        rows: [...old.rows.filter((r) => !take.has(r.d)), ...scan.rows.filter((r) => take.has(r.d))],
        hourly: [...old.hourly.filter((r) => !take.has(r.d)), ...scan.hourly.filter((r) => take.has(r.d))],
        sessions,
        limits: [...limits.values()].sort((a, b) => a.ts.localeCompare(b.ts)),
        ...(meta.accounts || old.accounts ? { accounts: { ...old.accounts, ...meta.accounts } } : {}),
        ...(meta.unassigned ? { unassigned: meta.unassigned } : {}),
        ...(meta.plan ? { plan: meta.plan } : {}),
        id: meta.id,
        ...(Object.keys(logins).length ? { logins } : {}),
        ...(meta.pricing !== undefined && { pricing: meta.pricing }),
    };
}

const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
const byJson = <T>(list: T[]) => list.map((v) => [JSON.stringify(v), v] as const).sort((a, b) => cmp(a[0], b[0])).map(([, v]) => v);
const byHour = (list: HourRow[]) =>
    list.map((r) => [JSON.stringify(r), r] as const)
        .sort(([ja, a], [jb, b]) => cmp(a.d, b.d) || cmp(a.h, b.h) || cmp(a.m, b.m) || cmp(ja, jb))
        .map(([, r]) => r);
const byTs = (list: LimitEvent[]) =>
    list.map((l) => [JSON.stringify(l), l] as const).sort(([ja, a], [jb, b]) => cmp(a.ts, b.ts) || cmp(ja, jb)).map(([, l]) => l);
const byKey = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => cmp(a, b)));

// The same snapshot always turns into the same text, so a file is written only when what it holds changed.
// Months ascending, then the header: a reader never finds a month in the list that is not there yet.
export function snapshotFiles(snap: Snapshot, stored: Map<string, string>): Map<string, string> {
    const { header, months } = split(snap);
    const files = new Map<string, string>();
    const put = (file: string, value: unknown) => {
        const text = encode(file, value);
        if (stored.get(file) !== text) files.set(file, text);
    };
    for (const m of header.months) {
        const month = months[m]!;
        put(monthPath(snap.machine, m), {
            rows: byJson(month.rows),
            hourly: byHour(month.hourly),
            sessions: byKey(month.sessions),
            limits: byTs(month.limits),
        });
    }
    put(headerPath(snap.machine), header.accounts ? { ...header, accounts: byKey(header.accounts) } : header);
    return files;
}

// What the index lists for these files, from their paths and the root files only: month files are never
// read, so this works on a read of the own machine's files. A machine on both forms is listed once, as new.
// In the root, a .json file is a machine still on the original cc-cost.mjs when it reads as one; its host
// may differ from the file's name. Only names a machine may have are listed.
export function indexText(files: Map<string, string>): string {
    const machines = new Set<string>();
    const old = new Set<string>();
    for (const [file, text] of files) {
        if (copyOf(files, file)) continue; // a copy of a header, of the index or of a root file
        const header = /^machines\/([^/]+)(\.cc-cost|\.json)$/.exec(file);
        if (header && validMachine(header[1]!)) (header[2] === EXT ? machines : old).add(header[1]!);
        if (file.includes('/') || !file.endsWith('.json') || file === OLD_PRICING) continue;
        let v;
        try {
            v = JSON.parse(text);
        } catch {
            continue;
        }
        if (!isLegacy(v)) continue;
        const name = typeof v.host === 'string' ? v.host : file.slice(0, -5);
        if (validMachine(name)) old.add(name);
    }
    const index: Index = { machines: [...machines].sort(), old: [...old].filter((m) => !machines.has(m)).sort() };
    return encode(INDEX, index);
}
