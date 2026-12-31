// Loading a data folder's archive: every machine by one rule, its newest form filled from the older ones, and the
// own machine strictly.

import { EXT } from '../core/container.ts';
import { fromLegacy, isLegacy, join, onePerId, type LegacySnapshot } from '../core/months.ts';
import { UNKNOWN, type Header, type LimitEvent, type MonthFile, type Row, type Snapshot } from '../core/types.ts';
import {
    ArchiveError, OLD_PRICING, asHeader, asMonth, asWhole, copyOf, decode, headerPath, monthPath, oldHeaderPath, oldMonthPath, validMachine,
} from './files.ts';
import { limitKey } from './merge.ts';

export interface Problem {
    file: string;
    kind: ArchiveError['kind'];
}
export interface Archive {
    snaps: Snapshot[];
    old: string[]; // machines found only in 2.0's or cc-cost.mjs's form
    problems: Problem[];
}
export interface Own {
    snap?: Snapshot; // the new form with its unlisted months, else those filled from old, else old
    old?: Snapshot; // everything the 2.0 and root files hold
    oldFiles: string[];
}

type Files = Map<string, string>;
type Read = (file: string, text: string) => unknown;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const parse: Read = (file, text) => {
    try {
        return JSON.parse(text);
    } catch {
        throw new ArchiveError('damaged', { file });
    }
};

// A new-form header with the months it lists; `missing` hears of each one not in files (a sync service still copying it)
function withMonths(files: Files, header: Header, missing: (file: string) => void): Snapshot {
    const months: MonthFile[] = [];
    for (const m of header.months) {
        const file = monthPath(header.machine, m);
        const text = files.get(file);
        if (text === undefined) missing(file);
        else months.push(asMonth(file, decode(file, text)));
    }
    return join(header, months);
}

// 2.0's header: a whole schema 2 file, or a schema 3 header (its months are read by the caller)
function oldHeader(files: Files, name: string): Header | Snapshot {
    const file = oldHeaderPath(name);
    const v = parse(file, files.get(file)!);
    if ((v as Partial<Snapshot> | null)?.schema !== 2) return asHeader(file, v, name);
    const whole = asWhole(file, v);
    if (whole.machine !== name) throw new ArchiveError('shape', { file });
    return whole;
}

// { date: { model: counters } }
const isObj = (v: unknown): v is object => typeof v === 'object' && v !== null;
const isDays = (days: unknown) => isObj(days) && Object.values(days).every((models) => isObj(models) &&
    Object.values(models).every((t) => Array.isArray(t) && t.every((n) => typeof n === 'number' && Number.isFinite(n))));
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);

// cc-cost.mjs files in the root, newest first (no `updated` last), then by file name. A host that is not a string
// is ignored. `problem` hears of a file that does not parse, with the machine its name would give, or that is
// mis-shaped, with the machine its host or name gives.
function roots(files: Files, problem: (p: Problem, machine: string) => void): { file: string; snap: Snapshot }[] {
    const found = [];
    for (const [file, t] of files) {
        // a sync service's copy of one is no machine's (doctor names it)
        if (file.includes('/') || !file.endsWith('.json') || file === OLD_PRICING || copyOf(files, file)) continue;
        const base = file.slice(0, -'.json'.length);
        let v: unknown;
        try {
            v = JSON.parse(t);
        } catch {
            problem({ file, kind: 'damaged' }, base);
            continue;
        }
        if (!isLegacy(v)) continue;
        if (!isDays(v.days)) {
            problem({ file, kind: 'shape' }, text(v.host) ?? base);
            continue;
        }
        const legacy: LegacySnapshot = { host: text(v.host), updated: text(v.updated), days: v.days };
        const snap = fromLegacy(legacy, base);
        if (validMachine(snap.machine)) found.push({ file, snap });
    }
    return found.sort((a, b) => cmp(b.snap.updated, a.snap.updated) || cmp(a.file, b.file));
}

// What `more` holds that `base` lacks is added: a day only `more` has, whole; on a day both have, the rows of
// sessions `base` has none of there (a 2.0 run after the conversion). A session is the unit a scan sees whole, so
// rows without one (cc-cost.mjs totals) are never added to a day that has rows, nor hours, which carry no session.
// Sessions, limit events and accounts are joined, `base` winning; what `base` says about itself stays as it is.
export function fill(base: Snapshot, more: Snapshot): Snapshot {
    const days = new Map<string, Set<string>>();
    for (const r of base.rows) days.set(r.d, (days.get(r.d) ?? new Set()).add(r.s));
    const lacks = (r: Row) => !days.has(r.d) || (r.s !== UNKNOWN && !days.get(r.d)!.has(r.s));

    const sessions = { ...base.sessions };
    for (const [id, s] of Object.entries(more.sessions)) {
        const was = sessions[id];
        sessions[id] = was ? { ...(s.first < was.first ? s : was), last: s.last > was.last ? s.last : was.last } : s;
    }
    const limits = new Map<string, LimitEvent>();
    for (const l of [...base.limits, ...more.limits]) {
        const seen = limits.get(limitKey(l));
        if (!seen || l.ts < seen.ts) limits.set(limitKey(l), l);
    }
    return {
        ...base,
        rows: [...base.rows, ...more.rows.filter(lacks)],
        hourly: [...base.hourly, ...more.hourly.filter((h) => !days.has(h.d))],
        sessions,
        limits: [...limits.values()].sort((a, b) => a.ts.localeCompare(b.ts)),
        ...(more.accounts && { accounts: { ...more.accounts, ...base.accounts } }),
    };
}

// One machine's data, the same for readers and sync: its new form (header and listed months), filled with every
// other form it has: new-form months the header does not list (a sync stopped between its months and its header),
// 2.0's header with every month file present, listed or not (2.0 wrote months before its header), or its schema 2
// file, then the root files named for it, newest first. `old` is what the 2.0 and root files hold, `snap` the rest
// (with no new header, what the machine says about itself is the 2.0 form's). Any damaged or mis-shaped file
// throws; `missing` hears of each listed month not in files. Without `withNew`, only the 2.0 and root files are read.
function machine(files: Files, name: string, missing: (file: string) => void, withNew: boolean): Own {
    const file = headerPath(name);
    const text = withNew ? files.get(file) : undefined;
    const header = text === undefined ? undefined : asHeader(file, decode(file, text), name);
    const fresh = header && withMonths(files, header, missing);
    const folder = `machines/${name}/`;
    const unlisted = [...files].filter(([f]) => {
        const m = f.slice(folder.length);
        return withNew && f.startsWith(folder) && /^\d{4}-(0[1-9]|1[0-2])\.cc-cost$/.test(m) && !header?.months.includes(m.slice(0, 7));
    }).map(([f, t]) => asMonth(f, decode(f, t)));

    const parts: Snapshot[] = [];
    const oldHead = oldHeaderPath(name);
    const monthFiles = [...files.keys()]
        .filter((f) => f.startsWith(folder) && f.endsWith('.json') && !f.slice(folder.length).includes('/') && !copyOf(files, f)).sort();
    const months = monthFiles.map((f) => asMonth(f, parse(f, files.get(f)!)));
    const head = files.has(oldHead) ? oldHeader(files, name) : undefined;
    if (head && 'months' in head) {
        for (const m of head.months) if (!files.has(oldMonthPath(name, m))) missing(oldMonthPath(name, m));
        parts.push(join(head, months));
    } else {
        if (head) parts.push(head);
        // months of an interrupted save beside a schema 2 file, or left after their header was removed
        if (months.length) parts.push(join({ schema: 3, machine: name, updated: '', timezone: UNKNOWN, months: [] }, months));
    }
    const rootFiles: string[] = [];
    for (const r of roots(files, (p, n) => {
        if (n === name) throw new ArchiveError(p.kind, { file: p.file });
    })) {
        if (r.snap.machine !== name) continue;
        rootFiles.push(r.file);
        parts.push(r.snap);
    }
    const oldFiles = [...(head ? [oldHead] : []), ...monthFiles, ...rootFiles];
    const old = parts.length ? parts.reduce(fill) : undefined;

    const extra = unlisted.length ? join({ schema: 4, machine: name, updated: '', timezone: UNKNOWN, months: [] }, unlisted) : undefined;
    let snap = fresh && extra ? fill(fresh, extra) : fresh;
    if (!snap && extra && old) {
        const { rows, hourly, sessions, limits } = fill(extra, old);
        snap = { ...old, rows, hourly, sessions, limits };
    }
    return { snap: snap ?? extra ?? old, old, oldFiles };
}

// A machine's data whole: what sync writes for it before its scan
export const whole = (own: Own): Snapshot | undefined => (own.old && own.snap !== own.old ? fill(own.snap!, own.old) : own.snap);

// Every machine named by a header in either form or by a root file, by the rule above. One whose files fail to load
// is a problem and left out; a new form that fails leaves its older forms to be read alone. A listed month missing
// is a problem, and the machine loads without it. Two names with one id count once (core's onePerId).
export function loadArchive(files: Files): Archive {
    const problems: Problem[] = [];
    // a file is reported once, though a machine read again, or a root file read for its machine, meets it twice
    const report = (p: Problem) => {
        if (!problems.some((q) => q.file === p.file)) problems.push(p);
    };
    const missing = (file: string) => report({ file, kind: 'missing' });
    const fresh = new Set<string>();
    const names = new Set<string>();
    for (const [file, text] of files) {
        const h = /^machines\/([^/]+)(\.cc-cost|\.json)$/.exec(file);
        // a copy of a header or of the index (a sync service's, or one made by hand) is no machine: doctor names it
        if (!h || !validMachine(h[1]!) || copyOf(files, file)) continue;
        names.add(h[1]!);
        if (h[2] === EXT) fresh.add(h[1]!);
    }
    for (const { snap } of roots(files, report)) names.add(snap.machine);

    const loaded: Snapshot[] = [];
    const take = (name: string, withNew: boolean): boolean => {
        try {
            const snap = whole(machine(files, name, missing, withNew));
            if (snap) loaded.push(snap);
            return true;
        } catch (e) {
            if (!(e instanceof ArchiveError)) throw e;
            report({ file: e.file!, kind: e.kind }); // the readers always name the file
            return false;
        }
    };
    for (const name of names) if (!take(name, true) && fresh.has(name)) take(name, false);

    const snaps = onePerId(loaded);
    return { snaps, old: [...names].filter((n) => !fresh.has(n)).sort(), problems };
}

// This machine only, and strictly: any damaged or mis-shaped own file, or a listed month missing, throws
export function loadOwn(files: Files, name: string): Own {
    return machine(files, name, (file) => {
        throw new ArchiveError('missing', { file });
    }, true);
}
