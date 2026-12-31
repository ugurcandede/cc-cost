// Anonymous daily statistics: one event a day per machine and one per completed setup, kept in analytics.json in the
// config folder and sent at most once a day through the beacon-api Worker (beacon's protocol) to PostHog EU. Never
// costs, token counts, names, ids of the archive or paths. Off with DO_NOT_TRACK, `config set analytics false` or CI.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decode, INDEX, type Index } from '../archive/files.ts';
import { localClock } from '../core/aggregate.ts';
import { PLANS } from '../core/plans.ts';
import { LANGS } from '../i18n/index.ts';
import { detectAccount } from '../scan/accounts.ts';
import { claudeSettingsFiles } from '../setup/hook.ts';
import { hasHook } from '../setup/runners.ts';
import { scheduleInstalled, type Exec } from '../setup/schedule.ts';
import { homeDir, saveConfig } from './config.ts';
import type { Context } from './context.ts';

export const ENDPOINT = 'https://beacon-api.ugurcan-dede.workers.dev/v1/events';
const QUEUE_MAX = 30;
const TIMEOUT = 3000;

export interface Event {
    name: string;
    props: Record<string, unknown>;
    ts: number;
    session_id: string;
    app_version: string;
    uuid: string;
}

interface Stored {
    v: 1;
    installId: string;
    shown: boolean; // the first-run line was shown: nothing is sent before
    recordedDay?: string; // the local day the last daily event was made
    sentDay?: string; // the local day of the last send, failed or not
    machineId?: string; // read when the daily event is made
    counts: Record<string, number>; // runs per command since the last daily event
    queue: Event[];
}

// ---------- on or off

export type Reason = 'ci' | 'dnt' | 'config' | 'offline';

const dnt = (v: string | undefined) => !!v && v !== '0' && v !== 'false';

// Off, in this order: CI, DO_NOT_TRACK, the config. --offline is on, but sends nothing this run.
export function analyticsState(ctx: Pick<Context, 'io' | 'config' | 'flags'>): { on: boolean; reason?: Reason } {
    const { env } = ctx.io;
    if (env.CI) return { on: false, reason: 'ci' };
    if (dnt(env.DO_NOT_TRACK)) return { on: false, reason: 'dnt' };
    if (ctx.config.analytics === false) return { on: false, reason: 'config' };
    return ctx.flags.offline ? { on: true, reason: 'offline' } : { on: true };
}

// As status shows it: on, or off, and why
export function stateText(ctx: Context): string {
    const { on, reason } = analyticsState(ctx);
    const A = ctx.t.analytics;
    return (on ? A.on : A.off) + (reason ? ` (${A.why[reason]})` : '');
}

const quietRun = (ctx: Context) => ctx.flags.json || ctx.flags.quiet;

// Statistics never break a command: any error of theirs (a config folder that cannot be written, a full disk, a probe
// that throws) is dropped, and nothing is printed for it
function safe<A extends unknown[]>(fn: (...args: A) => void) {
    return (...args: A) => {
        try {
            fn(...args);
        } catch {
            // the command goes on as if statistics were off
        }
    };
}

// Before the command: DO_NOT_TRACK is saved as `analytics: false` (the scheduled task does not see the shell's variables),
// said once; the command's own saves start from this config and keep it
export const honourDnt = safe((ctx: Context) => {
    if (analyticsState(ctx).reason !== 'dnt' || ctx.config.analytics === false) return;
    const next = { ...ctx.config, analytics: false };
    saveConfig(ctx.paths.configFile, next);
    ctx.config = next;
    if (!quietRun(ctx)) ctx.io.err(ctx.t.analytics.dnt);
});

// ---------- analytics.json

export const analyticsFile = (ctx: Context) => path.join(ctx.paths.configDir, 'analytics.json');

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// What the Worker takes: a name, a time, props that are an object
const validEvent = (e: unknown): e is Event =>
    isObj(e) && typeof e.name === 'string' && e.name !== '' && typeof e.ts === 'number' && Number.isFinite(e.ts) && isObj(e.props);

// The stored file; none when it is missing or not ours. Events the Worker would refuse are left out.
function read(file: string): Stored | undefined {
    let v: unknown;
    try {
        v = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
    if (!isObj(v) || v.v !== 1 || typeof v.installId !== 'string') return undefined;
    const s = v as unknown as Stored;
    return { ...s, shown: s.shown === true, counts: isObj(s.counts) ? s.counts : {}, queue: Array.isArray(s.queue) ? s.queue.filter(validEvent) : [] };
}

// Write-then-rename, readable by its owner only, as the config
function write(file: string, s: Stored) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file + '.tmp', { force: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(s) + '\n', { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}

const fresh = (): Stored => ({ v: 1, installId: randomUUID(), shown: false, counts: {}, queue: [] });

// ---------- ids

// UUIDv7: the time in ms, then random bits
export function uuid7(ms: number): string {
    const b = randomBytes(16);
    b.writeUIntBE(ms, 0, 6);
    b[6] = (b[6]! & 0x0f) | 0x70;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const h = b.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// One session per run of the CLI
const SESSION = uuid7(Date.now());

// beacon's machine id: one machine is one person across the owner's apps. Never the hardware id itself.
export const hashMachine = (raw: string) =>
    raw.trim() ? createHash('sha256').update('beacon-machine:' + raw.trim().toUpperCase()).digest('hex').slice(0, 32) : '';

const LINUX_IDS = ['/etc/machine-id', '/var/lib/dbus/machine-id'];

// The hardware id hashed; "" when the system does not say within 2 s
export function machineId(platform: NodeJS.Platform, exec: Exec, readFile = (f: string) => fs.readFileSync(f, 'utf8')): string {
    const run = (cmd: string, args: string[], pattern: RegExp) => hashMachine(pattern.exec(exec(cmd, args, undefined, { timeout: 2000 }).stdout)?.[1] ?? '');
    if (platform === 'darwin') return run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], /"IOPlatformUUID" = "([^"]+)"/);
    if (platform === 'win32') return run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], /MachineGuid\s+REG_SZ\s+(\S+)/);
    for (const file of LINUX_IDS) {
        try {
            const id = hashMachine(readFile(file));
            if (id) return id;
        } catch {
            // the next one
        }
    }
    return '';
}

// ---------- what is recorded

const today = (ctx: Context) => localClock(ctx.settings.timezone)(ctx.io.now().toISOString()).d;

// Where the data is, by kind; for a folder, the sync service its path suggests. The path itself is never sent.
const SERVICES: [RegExp, string][] = [
    [/dropbox/i, 'dropbox'],
    [/mobile documents|icloud/i, 'icloud'],
    [/onedrive/i, 'onedrive'],
    [/google ?drive|googledrive-/i, 'gdrive'],
];
export function where(ctx: Context): { mode: 'ssh' | 'local' | 'folder'; sync_service: string } {
    const { settings } = ctx;
    if (settings.remote) return { mode: 'ssh', sync_service: 'none' };
    if (settings.dataDir === path.resolve(ctx.paths.configDir, 'data')) return { mode: 'local', sync_service: 'none' };
    return { mode: 'folder', sync_service: SERVICES.find(([re]) => re.test(settings.dataDir!))?.[1] ?? 'other' };
}

// The schedule (left out when the scheduler did not say in time) and every account's hook, by the cheap checks (no
// PowerShell)
function automation(ctx: Context, exec: Exec) {
    const { io } = ctx;
    const home = homeDir(io.env, io.platform);
    const schedule = scheduleInstalled({ platform: io.platform, home, env: io.env, uid: 0, exec });
    return { ...(schedule !== undefined && { schedule }), hook: claudeSettingsFiles(ctx.settings.claudeDirs, io.env, home).every(hasHook) };
}

// The machines the archive's index lists; none when it does not read
function machinesIn(index: string | undefined): number | undefined {
    if (index === undefined) return undefined;
    try {
        const { machines, old } = decode(INDEX, index) as Index;
        return new Set([...machines, ...old]).size;
    } catch {
        return undefined;
    }
}

const PLAN_KEYS = [...Object.keys(PLANS), 'free'];

// This machine's accounts and their plans: as given in setup, else as the login says; only known plan keys
function accounts(ctx: Context) {
    const { settings, config } = ctx;
    const ids = new Map<string, string | undefined>();
    for (const dir of settings.claudeDirs) {
        const a = detectAccount(dir, settings.machine ?? '');
        ids.set(a.id, config.accounts?.[a.id]?.plan ?? a.plan);
    }
    const plans = [...new Set([...ids.values()].filter((p): p is string => !!p && PLAN_KEYS.includes(p)))].sort();
    return { accounts: ids.size, claude_folders: settings.claudeDirs.length, plans };
}

function event(ctx: Context, name: string, props: Record<string, unknown>): Event {
    const ts = ctx.io.now().getTime();
    return { name, props, ts, session_id: SESSION, app_version: ctx.pkg.version, uuid: uuid7(ts) };
}

function enqueue(s: Stored, e: Event) {
    s.queue.push(e);
    s.queue.splice(0, s.queue.length - QUEUE_MAX); // the oldest go
}

export interface RecordDeps {
    exec: Exec;
    index?: string; // the archive's index as the command read or wrote it
}

// After a command: its run counted; at the first run of a local day the daily event; the first-run line in a terminal.
// Off: nothing kept, analytics.json removed. The line is said once it is saved as said.
export const record = safe((ctx: Context, command: string, deps: RecordDeps) => {
    const file = analyticsFile(ctx);
    if (!analyticsState(ctx).on) return fs.rmSync(file, { force: true });
    const s = read(file) ?? fresh();
    s.counts[command] = (s.counts[command] ?? 0) + 1;
    const day = today(ctx);
    if (s.recordedDay !== day) {
        s.machineId = machineId(ctx.io.platform, deps.exec);
        const machines = machinesIn(deps.index);
        const { lang } = ctx.settings;
        enqueue(s, event(ctx, 'cc_cost_daily', {
            ...where(ctx), ...(machines !== undefined && { machines }), ...accounts(ctx), ...automation(ctx, deps.exec),
            ...(Object.hasOwn(LANGS, lang) && { lang }), commands: s.counts,
        }));
        s.counts = {};
        s.recordedDay = day;
    }
    const notice = !s.shown && ctx.io.interactive && !quietRun(ctx);
    if (notice) s.shown = true;
    write(file, s);
    if (notice) ctx.io.err(ctx.t.analytics.notice);
});

// A completed setup; setup always shows the first-run line
export const recordSetup = safe((ctx: Context, exec: Exec) => {
    if (!analyticsState(ctx).on) return;
    const file = analyticsFile(ctx);
    const s = read(file) ?? fresh();
    if (!ctx.flags.quiet) s.shown = true;
    enqueue(s, event(ctx, 'cc_cost_setup', { ...where(ctx), ...automation(ctx, exec) }));
    write(file, s);
    if (!ctx.flags.quiet) ctx.io.err(ctx.t.analytics.notice);
});

// After a command: counted and sent, from the config as the command left it; a config that no longer reads ends it there
export async function afterCommand(reload: () => Context, command: string, deps: RecordDeps) {
    let ctx: Context;
    try {
        ctx = reload();
    } catch {
        return;
    }
    record(ctx, command, deps);
    await flush(ctx, deps.exec);
}

// ---------- sending

// The endpoint; a test's fake Worker only on this computer
export function endpoint(env: Context['io']['env']): string {
    const url = env.CC_COST_ANALYTICS_URL;
    return url && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url) ? url : ENDPOINT;
}

const OS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function osVersion(platform: NodeJS.Platform, exec: Exec): string {
    if (platform !== 'darwin') return os.release();
    const r = exec('sw_vers', ['-productVersion'], undefined, { timeout: 2000 });
    return (r.status === 0 && r.stdout.trim()) || os.release();
}

export function batch(ctx: Context, s: Stored, exec: Exec) {
    const { platform } = ctx.io;
    const version = ctx.pkg.version;
    return {
        app: 'cc-cost',
        install_id: s.installId,
        machine_id: s.machineId ?? '',
        sent_at: ctx.io.now().getTime(),
        context: {
            app_version: version, os: OS[platform] ?? platform, os_version: osVersion(platform, exec), arch: os.arch(),
            locale: Intl.DateTimeFormat().resolvedOptions().locale.replace(/-/g, '_'), node_version: process.versions.node,
            lib: 'cc-cost', lib_version: version,
        },
        events: s.queue,
    };
}

// At the end of a command: the queue sent once a local day, only after the first-run line was shown, never from the
// hook's sync or offline. Accepted, or refused as a bad batch (400, 413, 422), the events go; any other answer keeps
// them for the next day. Never throws, never prints.
export async function flush(ctx: Context, exec: Exec) {
    try {
        await send(ctx, exec);
    } catch {
        // as safe(): the command goes on
    }
}

async function send(ctx: Context, exec: Exec) {
    const state = analyticsState(ctx);
    if (!state.on || state.reason === 'offline' || ctx.flags['from-hook']) return;
    const file = analyticsFile(ctx);
    const s = read(file);
    const day = today(ctx);
    if (!s?.shown || !s.queue.length || s.sentDay === day) return;
    s.sentDay = day;
    write(file, s);
    let status = 0;
    try {
        const res = await fetch(endpoint(ctx.io.env), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch(ctx, s, exec)), signal: AbortSignal.timeout(TIMEOUT),
        });
        status = res.status;
    } catch {
        // no answer: kept
    }
    if (!((status >= 200 && status < 300) || [400, 413, 422].includes(status))) return;
    // what another run added meanwhile stays
    const now = read(file);
    if (!now) return;
    const sent = new Set(s.queue.map((e) => e.uuid));
    write(file, { ...now, queue: now.queue.filter((e) => !sent.has(e.uuid)) });
}
