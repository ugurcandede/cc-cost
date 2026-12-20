// The archive's files: where each lives, which machine names may name them, and reading them in and out of the
// container. No node: imports: the page reads the files with this same code.

import { EXT, unwrap, wrap } from './container.ts';
import type { Header, MonthFile, Snapshot } from './types.ts';

// Paths in a store are relative and POSIX, so the same text names a file in a folder, in a tar and on a server.
// Not empty, not absolute (nor a Windows drive), no backslash or control character, no empty, `.` or `..` segment,
// and none of the names the stores keep for themselves: a half-written file (`.tmp`) and a staging folder (`.incoming-`).
export const validPath = (p: string): boolean =>
    !/[\\\x00-\x1f\x7f]|^[A-Za-z]:/.test(p) &&
    p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !s.endsWith('.tmp') && !s.startsWith('.incoming-'));

export const INDEX = `machines/index${EXT}`;
export const OVERRIDES = `pricing${EXT}`;

export const headerPath = (m: string) => `machines/${m}${EXT}`;
export const monthPath = (m: string, month: string) => `machines/${m}/${month}${EXT}`;
export const pricesPath = (m: string) => `machines/${m}/prices${EXT}`;
// 2.0's schema 2 and 3 files
export const oldHeaderPath = (m: string) => `machines/${m}.json`;
export const oldMonthPath = (m: string, month: string) => `machines/${m}/${month}.json`;

// The list of machines: those on the new form, and those still only on 2.0's
export interface Index {
    machines: string[];
    old: string[];
}

// A machine name names files and a folder: nothing a file system refuses (Windows' device names included), no dot or
// space at either end, not "index" in any case (the list of machines, on case-insensitive volumes too), not "backup"
// (the folder of the conversion's copies), nothing the stores reserve, and no path built from it refused.
export const validMachine = (name: string): boolean =>
    /^[^\\/:*?"<>|\x00-\x1f]+$/.test(name) &&
    !/^[ .]|[ .]$/.test(name) &&
    !['index', 'backup'].includes(name.toLowerCase()) &&
    !name.toLowerCase().endsWith('.tmp') &&
    !/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$|CLOCK\$)(\.|$)/i.test(name) &&
    [headerPath(name), monthPath(name, '2000-01'), pricesPath(name), oldHeaderPath(name), oldMonthPath(name, '2000-01')].every(validPath);

// 2.0's .json files say nothing of where they belong: a copy is known by the exact names sync services give one, before
// the extension: Dropbox's " (<who>'s conflicted copy <YYYY-MM-DD>)", Syncthing's ".sync-conflict-<YYYYMMDD>-<HHMMSS>-<id>",
// Google Drive's and OneDrive's " (<n>)"
const JSON_COPY = / \([^/]+['’]s conflicted copy \d{4}-\d{2}-\d{2}\)$|\.sync-conflict-\d{8}-\d{6}-[A-Za-z0-9]+$| \(\d+\)$/;

// The file a copy in `files` is of: a .cc-cost file that declares another path than the one it is under (a sync
// service's conflicted copy, or one copied by hand), or a 2.0 .json file under a name a sync service gives a copy,
// beside the file it names: alone, "pc (1).json" is a 2.0 file like any other. Undefined for any other file, a damaged
// one included.
export function copyOf(files: Map<string, string>, file: string): string | undefined {
    if (file.endsWith(EXT)) {
        let found;
        try {
            found = unwrap(files.get(file)!).path;
        } catch {
            return undefined;
        }
        return found === declared(file) ? undefined : found + EXT;
    }
    if (!file.endsWith('.json')) return undefined;
    const original = file.slice(0, -'.json'.length).replace(JSON_COPY, '') + '.json';
    return original !== file && files.has(original) ? original : undefined;
}

export class ArchiveError extends Error {
    readonly kind: 'damaged' | 'path' | 'shape' | 'missing' | 'id' | 'readback' | 'exists' | 'unknown';
    readonly file?: string;
    readonly machine?: string;
    constructor(kind: ArchiveError['kind'], where: { file?: string; machine?: string }) {
        super(`${kind}: ${where.file ?? where.machine}`);
        this.kind = kind;
        this.file = where.file;
        this.machine = where.machine;
    }
}

// A file declares its own path without the extension, so a copy at another path is caught
const declared = (file: string) => file.slice(0, -EXT.length);

export const encode = (file: string, value: unknown): string => wrap(declared(file), value);

export function decode(file: string, text: string): unknown {
    let found;
    try {
        found = unwrap(text);
    } catch {
        // unwrap throws only ContainerError
        throw new ArchiveError('damaged', { file });
    }
    if (found.path !== declared(file)) throw new ArchiveError('path', { file });
    return found.value;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isRecord = (v: unknown): v is Obj =>
    isObj(v) && typeof v.d === 'string' && typeof v.m === 'string' &&
    Array.isArray(v.t) && v.t.every((n) => typeof n === 'number' && Number.isFinite(n));
const isMonth = (v: Obj) =>
    Array.isArray(v.rows) && v.rows.every(isRecord) &&
    Array.isArray(v.hourly) && v.hourly.every((r) => isRecord(r) && Number.isInteger(r.h) && (r.h as number) >= 0 && (r.h as number) <= 23) &&
    isObj(v.sessions) && Array.isArray(v.limits);

function check(file: string, ok: boolean): void {
    if (!ok) throw new ArchiveError('shape', { file });
}

// A new-form header's machine must match its file name: pass that name as machine. `updated` may be empty; only 2.0's
// schema 3 headers may lack it (doctor names such a machine). A month listed twice is read once. A `pricing` that is
// not a boolean is dropped.
export function asHeader(file: string, v: unknown, machine?: string): Header {
    check(file, isObj(v) && (v.schema === 3 || v.schema === 4) && typeof v.machine === 'string' &&
        (machine === undefined || v.machine === machine) && (typeof v.updated === 'string' || (v.schema === 3 && v.updated === undefined)) && typeof v.timezone === 'string' &&
        Array.isArray(v.months) && v.months.every((m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m)));
    const header = { ...(v as Header) };
    header.months = [...new Set(header.months)];
    if (typeof header.pricing !== 'boolean') delete header.pricing;
    return header;
}

// 2.0's machines/<m>.json from before months were split: everything in one file
export function asWhole(file: string, v: unknown): Snapshot {
    check(file, isObj(v) && v.schema === 2 && typeof v.machine === 'string' && typeof v.timezone === 'string' && isMonth(v));
    return v as unknown as Snapshot;
}

export function asMonth(file: string, v: unknown): MonthFile {
    check(file, isObj(v) && isMonth(v));
    return v as unknown as MonthFile;
}
