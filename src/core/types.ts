// Snapshot format: schema 4 marks the .cc-cost container, schemas 3 and 2 are still read. Everything here is
// synced between machines and outlives the transcripts it came from, so the archive is append-only: never
// repurpose an index or a key.

// Positions in a token counter array (Row.t, HourRow.t).
export const T = {
    input: 0,
    write5m: 1,
    write1h: 2,
    read: 3,
    output: 4,
    calls: 5,
    thinking: 6,
    webSearch: 7,
    webFetch: 8,
    maxContext: 9, // largest single-call context (input + cache write + cache read)
    // calls by context size: < 50K, 50K-200K, 200K-500K, >= 500K tokens
    ctx50k: 10,
    ctx200k: 11,
    ctx500k: 12,
    ctxOver500k: 13,
} as const;
export const T_LEN = 14;
export const CTX_BOUNDS = [50_000, 200_000, 500_000];
// hi maps a tier threshold in tokens, as a decimal string ("100000"), to HI_LEN counters: the same token types
// as t[0..4] (input, write5m, write1h, read, output), summed over calls whose prompt exceeded that threshold and
// no higher threshold of the same model.
export const HI_LEN = 5;

export interface Row {
    d: string; // local date, YYYY-MM-DD
    p: string; // project (basename of cwd, or a hash when anonymized)
    s: string; // session id
    m: string; // normalized model id
    f?: 1; // fast mode
    a?: string; // subagent type; absent on the main thread
    k?: string; // skill the call is attributed to
    x?: string; // MCP server the call is attributed to
    e?: string; // effort level
    ep?: string; // entrypoint (cli, sdk-cli, ...)
    bg?: 1; // background session
    ac?: string; // account (see accounts.ts); absent on rows synced before accounts were told apart
    t: number[];
    br?: string; // git branch
    pl?: string; // plugin
    cr?: string; // <provider>/<credential>
    g?: string; // inference geography
    hi?: Record<string, number[]>; // see HI_LEN
}

export interface HourRow {
    d: string;
    h: number; // local hour 0-23
    m: string;
    f?: 1;
    ac?: string;
    t: number[];
    hi?: Record<string, number[]>;
    // The minutes in which this row's calls happened, for the 5-hour windows: [UTC hour (epoch ms / 3,600,000), set]
    // pairs, ascending, the set being 15 hex digits whose number (BigInt('0x' + set)) has bit i on when minute i of that
    // UTC hour saw a call. Usually one pair; two when the local hour spans two UTC hours (a half-hour offset, the hour
    // repeated when the clocks go back). Absent on rows synced before 3.0.
    um?: [number, string][];
}

export interface SessionMeta {
    p: string;
    first: string; // ISO timestamps
    last: string;
}

export interface LimitEvent {
    ts: string; // first time this limit period was hit
    type: string; // five_hour, seven_day, ...
    status: string; // rejected, allowed_warning, ...
    resetsAt?: number; // epoch seconds; identifies the limit period, so retries within it count once
    ac?: string; // limits belong to an account's subscription
}

// What a machine knows about an account it reads; every machine writes it for its own accounts, so
// reports on any machine can name them and price their plans.
export interface AccountMeta {
    name?: string; // given by the user
    plan?: string; // key of PLANS, or "free" for a sponsored seat
    price?: number; // $ a month, instead of the plan's list price
    folder?: string; // the Claude Code folder's name, the label when no name was given
}

// A machine's data as it is read: every month together. Schema 2 files hold all of it in one file;
// schemas 3 and 4 keep a header (machine, timezone, accounts, the list of months) beside one file per month.
export interface Snapshot {
    schema: 2 | 3 | 4;
    machine: string;
    // a schema 3 header (2.0's, or one made by hand) may lack it at run time; every comparison takes a missing one as
    // the oldest
    updated: string;
    timezone: string;
    rows: Row[];
    hourly: HourRow[];
    sessions: Record<string, SessionMeta>;
    limits: LimitEvent[];
    accounts?: Record<string, AccountMeta>; // by account id
    unassigned?: string; // the account this machine's rows without one belong to, as the user chose
    plan?: string; // the plan setting on this machine, for rows that belong to no account
    id?: string; // machine id
    logins?: Record<string, Login[]>; // by Claude Code folder name (AccountMeta.folder): its login over time, oldest first
    pricing?: boolean; // whether the data folder held pricing.cc-cost once this machine's last sync was done; absent before 3.0's
}

// A Claude Code folder logged in to `account` (an id, as accounts.ts makes it) from `at` (ISO time) on, as this
// machine's syncs saw it: the earliest call after the sync before the one that saw it, else that sync's time
export interface Login {
    at: string;
    account: string;
}
// A folder's history keeps this many logins, the oldest dropped first
export const LOGINS_KEPT = 500;

// Schema 3 on disk: machines/<machine>.json, and machines/<machine>/<YYYY-MM>.json for each month listed
export interface Header extends Omit<Snapshot, 'schema' | 'rows' | 'hourly' | 'sessions' | 'limits'> {
    schema: 3 | 4; // 3 read from 2.0 files, 4 written by 3.0
    months: string[];
}
export type MonthFile = Pick<Snapshot, 'rows' | 'hourly' | 'sessions' | 'limits'>;

export const UNKNOWN = '(unknown)';
