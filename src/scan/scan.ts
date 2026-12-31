import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { addMinute, localClock } from '../core/aggregate.ts';
import { normModel } from '../core/pricing.ts';
import { CTX_BOUNDS, HI_LEN, T, T_LEN, UNKNOWN, type HourRow, type LimitEvent, type Login, type MonthFile, type Row, type SessionMeta } from '../core/types.ts';
import { accountId, addLogins, folderKey } from './accounts.ts';
import { anonymous, projectRoot } from './project.ts';

export interface ScanOptions {
    timezone: string;
    anonymize: boolean;
    folderAccount?: Record<string, string>; // Claude Code folder -> account id of its current login
    stored?: Record<string, string>; // session id -> account already stored for it
    // The folders' logins over time (Snapshot.logins), and each folder's current login (by folderKey) to add to them,
    // starting at its earliest call after `since` (the previous sync; none: every call)
    history?: { logins: Record<string, Login[]>; current: Record<string, string>; since?: string; now: string };
    thresholds: Record<string, number[]>; // tierThresholds() of the price table; {} for none
}

export interface ScanResult extends MonthFile {
    files: number;
    duplicates: number;
    owners: Record<string, string>; // account id of a session-owner record -> name of the first folder it was seen in
    logins: Record<string, Login[]>; // the history with this scan's logins added; {} without one
}

// The subset of a transcript line we read. Everything else, including message content, is ignored.
interface Usage {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
    output_tokens_details?: { thinking_tokens?: number };
    server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number };
    speed?: string;
    inference_geo?: unknown;
}

interface Call {
    file: number; // index into the sorted file list
    line: number;
    ts: string;
    session: string;
    cwd: string;
    model: string;
    usage: Usage;
    agent?: string;
    skill?: string;
    mcp?: string;
    effort?: string;
    entrypoint?: string;
    background: boolean;
    branch?: string;
    plugin?: string;
}

// Lines without one of these are not parsed
const WANTED = ['"usage"', '"quotaLimits"', '"session-owner"', '"api-request-route"'];

const zeros = () => new Array<number>(T_LEN).fill(0);

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

// Snapshots are synced JSON; keep absent dimensions out of them instead of writing nulls.
function defined<O extends object>(o: O): O {
    for (const k of Object.keys(o) as (keyof O)[]) if (o[k] === undefined) delete o[k];
    return o;
}

// Records without a timestamp that hold for a session from where they sit ("api-request-route",
// "session-owner"). For a call, the latest record of its session before it in its file, else the
// first after it there; when the file has none for that session, the session's value from other files
// if only one value was seen.
function positioned() {
    const inFile = new Map<string, { line: number; value: string }[]>(); // file\0session -> records in line order
    const seen = new Map<string, Set<string>>(); // session -> values
    return {
        add(file: number, session: string, line: number, value: string) {
            const key = `${file}\0${session}`;
            const list = inFile.get(key);
            if (list) list.push({ line, value });
            else inFile.set(key, [{ line, value }]);
            const values = seen.get(session);
            if (values) values.add(value);
            else seen.set(session, new Set([value]));
        },
        at(file: number, session: string, line: number): string | undefined {
            const list = inFile.get(`${file}\0${session}`);
            if (list) return list.findLast((r) => r.line < line)?.value ?? list[0]!.value;
            const values = seen.get(session);
            return values?.size === 1 ? [...values][0] : undefined;
        },
    };
}

function listJsonl(dir: string, out: string[]) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) listJsonl(p, out);
        else if (e.name.endsWith('.jsonl')) out.push(p);
    }
}

// A call's input, cache write 5m, cache write 1h, cache read and output: t[0..4] and the hi counters
function parts(u: Usage): number[] {
    const cc = u.cache_creation ?? {};
    // Older transcripts only have the combined counter; treat it as the 5m tier.
    const w5 = cc.ephemeral_5m_input_tokens ?? (cc.ephemeral_1h_input_tokens ? 0 : u.cache_creation_input_tokens ?? 0);
    const w1 = cc.ephemeral_1h_input_tokens ?? 0;
    return [u.input_tokens ?? 0, w5, w1, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0];
}

// tokens: parts(u); context: its input + cache writes + cache read
function addUsage(t: number[], u: Usage, tokens: number[], context: number) {
    for (let i = 0; i < HI_LEN; i++) t[i]! += tokens[i]!;
    t[T.calls]! += 1;
    t[T.thinking]! += u.output_tokens_details?.thinking_tokens ?? 0;
    t[T.webSearch]! += u.server_tool_use?.web_search_requests ?? 0;
    t[T.webFetch]! += u.server_tool_use?.web_fetch_requests ?? 0;
    t[T.maxContext] = Math.max(t[T.maxContext]!, context);
    const bucket = CTX_BOUNDS.findIndex((b) => context < b);
    t[T.ctx50k + (bucket < 0 ? CTX_BOUNDS.length : bucket)]! += 1;
}

// A call of a tiered key over a threshold: its parts also go to hi under the highest threshold below its prompt
function addHi(r: { hi?: Record<string, number[]> }, threshold: number | undefined, tokens: number[]) {
    if (threshold === undefined) return;
    const hi = ((r.hi ??= {})[String(threshold)] ??= new Array<number>(HI_LEN).fill(0));
    for (let i = 0; i < HI_LEN; i++) hi[i]! += tokens[i]!;
}

export async function scan(dirs: string[], opts: ScanOptions): Promise<ScanResult> {
    // Listed before the first await; each folder's files in path order, so ties never depend on directory order
    const files: { file: string; folder: string; key: string; account?: string }[] = [];
    for (const dir of dirs) {
        const found: string[] = [];
        listJsonl(path.join(dir, 'projects'), found);
        const folder = path.basename(path.resolve(dir));
        for (const file of found.sort()) files.push({ file, folder, key: folderKey(dir), account: opts.folderAccount?.[dir] });
    }

    const calls = new Map<string, Call>();
    const hits: { file: number; line: number; session: unknown; ts: string; q: Record<string, unknown> }[] = [];
    const routes = positioned(), owned = positioned();
    const owners: Record<string, string> = {};
    let duplicates = 0;

    for (const [index, { file, folder }] of files.entries()) {
        const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
        let n = 0;
        try {
            for await (const line of rl) {
                n++;
                if (!WANTED.some((w) => line.includes(w))) continue;
                let d;
                try {
                    d = JSON.parse(line);
                } catch {
                    continue; // a line cut off by a crash or a concurrent write
                }
                if (d.type === 'api-request-route') {
                    if (text(d.provider) && text(d.credential)) routes.add(index, d.sessionId ?? '', n, `${d.provider}/${d.credential}`);
                    continue;
                }
                if (d.type === 'session-owner') {
                    const uuid = text(d.accountUuid);
                    if (uuid) {
                        const id = accountId(uuid, text(d.organizationUuid));
                        owned.add(index, d.sessionId ?? '', n, id);
                        owners[id] ??= folder;
                    }
                    continue;
                }

                // Its account needs the owner records of the whole file, so it is taken after reading
                if (d.quotaLimits && d.timestamp) hits.push({ file: index, line: n, session: d.sessionId, ts: d.timestamp, q: d.quotaLimits });

                const msg = d.message;
                if (d.type !== 'assistant' || !msg?.usage || !msg.model || msg.model === '<synthetic>' || !d.timestamp) continue;

                // Resume and compaction rewrite the same message into several files; streaming writes one
                // line per content block with output_tokens still growing. Keep the most complete copy.
                const key = `${msg.id}|${d.requestId}`;
                const prev = calls.get(key);
                if (prev) duplicates++;
                if (prev && (prev.usage.output_tokens ?? 0) >= (msg.usage.output_tokens ?? 0)) continue;
                calls.set(key, {
                    file: index,
                    line: n,
                    ts: d.timestamp,
                    session: d.sessionId ?? '',
                    cwd: d.cwd ?? '',
                    model: msg.model,
                    usage: msg.usage,
                    agent: d.isSidechain ? d.attributionAgent || 'subagent' : undefined,
                    skill: d.attributionSkill,
                    mcp: d.attributionMcpServer,
                    effort: d.effort,
                    entrypoint: d.entrypoint,
                    background: d.sessionKind === 'bg',
                    branch: text(d.gitBranch),
                    plugin: text(d.attributionPlugin),
                });
            }
        } catch (e) {
            // A resumed session links its subagent transcripts to the original session's; once cleanup
            // deletes the original, the link dangles. A file can also be deleted after it was listed.
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
    }

    // Each folder's earliest call after the previous sync: where a login seen now starts
    const h = opts.history;
    const since = h?.since === undefined ? -Infinity : Date.parse(h.since);
    const first: Record<string, string> = {};
    for (const c of calls.values()) {
        const key = files[c.file]!.key, was = first[key];
        if (Date.parse(c.ts) > since && (was === undefined || Date.parse(c.ts) < Date.parse(was))) first[key] = c.ts;
    }
    const logins = h ? addLogins(h.logins, h.current, first, h.now) : {};
    const history = new Map(Object.entries(logins).map(([key, list]) => [key, list.map((l) => ({ at: Date.parse(l.at), account: l.account }))]));
    const loginAt = (key: string, ts: string) => history.get(key)?.findLast((l) => l.at <= Date.parse(ts))?.account;

    // The session's owner by position (see positioned), else the folder's login at the time (its history), else the
    // account stored for the session, else the folder's current login. Without a session, the history, else the folder's.
    const accountOf = (file: number, session: unknown, line: number, ts: string) => {
        const id = text(session);
        return (id && owned.at(file, id, line)) || loginAt(files[file]!.key, ts) || (id && opts.stored?.[id]) || files[file]!.account;
    };

    const limits = new Map<string, LimitEvent>();
    for (const { file, line, session, ts, q } of hits) {
        const ac = accountOf(file, session, line, ts);
        // Retries inside one limit period share resetsAt; keep the first hit of each period.
        const key = `${ac}|${q.rateLimitType}|${q.status}|${q.resetsAt ?? ts}`;
        const seen = limits.get(key);
        if (!seen || ts < seen.ts)
            limits.set(key, defined({ ts, type: String(q.rateLimitType), status: String(q.status), resetsAt: typeof q.resetsAt === 'number' ? q.resetsAt : undefined, ac }));
    }

    const at = localClock(opts.timezone);
    const projects = new Map<string, string>();
    const project = (cwd: string) => {
        let name = projects.get(cwd);
        if (name === undefined) {
            name = (cwd && projectRoot(cwd).split(/[\\/]/).filter(Boolean).pop()) || UNKNOWN;
            if (opts.anonymize) name = anonymous('p', name);
            projects.set(cwd, name);
        }
        return name;
    };

    const rows = new Map<string, Row>(), hourly = new Map<string, HourRow>();
    const sessions: Record<string, SessionMeta> = {};
    for (const c of calls.values()) {
        const { d, h } = at(c.ts);
        const m = normModel(c.model), f = c.usage.speed === 'fast' ? (1 as const) : undefined, p = project(c.cwd);
        const bg = c.background ? (1 as const) : undefined;
        const ac = accountOf(c.file, c.session, c.line, c.ts);
        const br = c.branch && opts.anonymize ? anonymous('b', c.branch) : c.branch;
        const pl = c.plugin;
        const cr = routes.at(c.file, c.session, c.line);
        const geo = text(c.usage.inference_geo);
        const g = geo !== 'global' && geo !== 'not_available' ? geo : undefined;
        const rowKey = [d, p, c.session, m, f, c.agent, c.skill, c.mcp, c.effort, c.entrypoint, bg, ac, br, pl, cr, g].join('\0');
        let row = rows.get(rowKey);
        if (!row) {
            row = defined({ d, p, s: c.session, m, f, a: c.agent, k: c.skill, x: c.mcp, e: c.effort, ep: c.entrypoint, bg, ac, t: zeros(), br, pl, cr, g });
            rows.set(rowKey, row);
        }
        const tokens = parts(c.usage);
        const prompt = tokens[0]! + tokens[1]! + tokens[2]! + tokens[3]!;
        const threshold = opts.thresholds[f ? `${m}-fast` : m]?.findLast((x) => x < prompt);
        addUsage(row.t, c.usage, tokens, prompt);
        addHi(row, threshold, tokens);

        const hourKey = `${d}|${h}|${m}|${f}|${ac}`;
        let hr = hourly.get(hourKey);
        if (!hr) hourly.set(hourKey, (hr = defined({ d, h, m, f, ac, t: zeros(), um: [] })));
        addUsage(hr.t, c.usage, tokens, prompt);
        addMinute(hr.um!, Date.parse(c.ts));
        addHi(hr, threshold, tokens);

        const s = (sessions[c.session] ??= { p, first: c.ts, last: c.ts });
        if (c.ts < s.first) s.first = c.ts;
        if (c.ts > s.last) s.last = c.ts;
    }

    return { rows: [...rows.values()], hourly: [...hourly.values()], sessions, limits: [...limits.values()], files: files.length, duplicates, owners, logins };
}
