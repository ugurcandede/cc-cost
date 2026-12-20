// What a command runs on: the flags, the config, the settings resolved from them once, the store, and the io.
// Nothing here reads the process: bin.ts builds the io from it, and tests pass their own.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import pkg from '../../package.json' with { type: 'json' };
import { INDEX } from '../archive/files.ts';
import { fill, texts, type Dict } from '../i18n/index.ts';
import { claudeDirs } from '../scan/folders.ts';
import type { Tty } from '../setup/prompt.ts';
import { folderStore } from '../store/folder.ts';
import { parseRemote, remoteParts } from '../store/remote.ts';
import { sshStore, type Runner, type SshError } from '../store/ssh.ts';
import type { Store } from '../store/store.ts';
import { configDir, configFile, homeDir, loadConfig, type Config, type Env } from './config.ts';
import { painter, type Painter } from './format.ts';

export interface Io {
    out(s: string): void;
    err(s: string): void;
    env: Env;
    platform: NodeJS.Platform;
    now(): Date;
    interactive: boolean; // a terminal on both ends
    color: boolean;
    input: Tty['input']; // the terminal the questions use
    output: Tty['output'];
}

const OPTIONS = {
    since: { type: 'string' },
    until: { type: 'string' },
    last: { type: 'string' },
    machine: { type: 'string', multiple: true },
    account: { type: 'string', multiple: true },
    project: { type: 'string', multiple: true },
    model: { type: 'string', multiple: true },
    session: { type: 'string', multiple: true },
    agent: { type: 'string', multiple: true },
    skill: { type: 'string', multiple: true },
    mcp: { type: 'string', multiple: true },
    json: { type: 'boolean' },
    csv: { type: 'boolean' },
    breakdown: { type: 'boolean' },
    'by-machine': { type: 'boolean' },
    limit: { type: 'string' },
    lang: { type: 'string' },
    tz: { type: 'string' },
    'no-color': { type: 'boolean' },
    'no-sync': { type: 'boolean' },
    offline: { type: 'boolean' },
    quiet: { type: 'boolean' },
    refresh: { type: 'boolean' },
    'sync-dir': { type: 'string' },
    yes: { type: 'boolean', short: 'y' },
    'no-schedule': { type: 'boolean' },
    'no-hook': { type: 'boolean' },
    remove: { type: 'boolean' },
    serve: { type: 'boolean' },
    'no-open': { type: 'boolean' },
    keep: { type: 'boolean' },
    'no-move': { type: 'boolean' },
    'from-hook': { type: 'boolean' }, // the hook's sync; not in the help
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
} as const;

export interface Flags {
    since?: string;
    until?: string;
    last?: string;
    machine?: string[];
    account?: string[];
    project?: string[];
    model?: string[];
    session?: string[];
    agent?: string[];
    skill?: string[];
    mcp?: string[];
    json?: boolean;
    csv?: boolean;
    breakdown?: boolean;
    'by-machine'?: boolean;
    limit?: string;
    lang?: string;
    tz?: string;
    'no-color'?: boolean;
    'no-sync'?: boolean;
    offline?: boolean;
    quiet?: boolean;
    refresh?: boolean;
    'sync-dir'?: string;
    yes?: boolean;
    'no-schedule'?: boolean;
    'no-hook'?: boolean;
    remove?: boolean;
    serve?: boolean;
    'no-open'?: boolean;
    keep?: boolean;
    'no-move'?: boolean;
    'from-hook'?: boolean;
    help?: boolean;
    version?: boolean;
}

// The options, and the command with its arguments. An unknown option throws parseArgs' own error.
export function parseFlags(argv: string[]): { flags: Flags; args: string[] } {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
    return { flags: values, args: positionals };
}

export interface Settings {
    dataDir?: string; // none with a server
    remote?: string;
    machine?: string; // none until the first sync chooses one
    machineId?: string;
    lang: string;
    timezone: string;
    anonymize: boolean;
    plan?: string;
    claudeDirs: string[];
    accounts?: Config['accounts'];
    unassigned?: string;
}

// Each setting from, in order: flag, environment, config file, default, as 2.0. A folder given for this run
// takes the place of the server. An empty value counts as unset.
export function resolveSettings(flags: Flags, config: Config, env: Env, platform: NodeJS.Platform): Settings {
    const folder = flags['sync-dir'] || env.CC_COST_DIR || undefined;
    const remote = folder ? undefined : config.remote || undefined;
    return {
        dataDir: remote ? undefined : path.resolve(folder ?? config.syncDir ?? path.join(configDir(env, platform), 'data')),
        machine: config.machine,
        machineId: config.machineId,
        lang: flags.lang ?? config.lang ?? 'en',
        timezone: flags.tz ?? config.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        anonymize: !!config.anonymizeProjects,
        plan: config.plan,
        claudeDirs: claudeDirs(config.claudeDirs, env, homeDir(env, platform)),
        remote,
        accounts: config.accounts,
        unassigned: config.unassigned,
    };
}

// A store as the settings name it: the server, else the folder
export const storePlace = (s: Settings): string => s.remote ?? s.dataDir!;

// Whether two settings name one store: the same server, or the same folder through links and, on macOS and Windows,
// in any letter case
export function samePlace(a: Settings, b: Settings, platform: NodeJS.Platform): boolean {
    if (a.remote || b.remote) return a.remote === b.remote;
    const real = (dir: string) => {
        let p: string;
        try {
            p = fs.realpathSync(dir);
        } catch {
            p = path.resolve(dir); // not there (yet)
        }
        return platform === 'darwin' || platform === 'win32' ? p.toLowerCase() : p;
    };
    return real(a.dataDir!) === real(b.dataDir!);
}

// The settings as `config` prints them: the data folder under 2.0's key, which users and scripts read
export function settingsJson({ dataDir, ...rest }: Settings) {
    return { syncDir: dataDir, ...rest };
}

// A remote in the config that does not parse (one typed into the file by hand)
export class RemoteError extends Error {
    readonly remote: string;
    constructor(remote: string) {
        super(`not user@host:path or ssh://user@host:port/path: ${remote}`);
        this.remote = remote;
    }
}

export function storeFor(settings: Settings, runner?: Runner): Store {
    const { remote } = settings;
    if (remote && !parseRemote(remote)) throw new RemoteError(remote);
    // without a server, resolveSettings always sets dataDir
    return remote ? sshStore(remote, runner) : folderStore(settings.dataDir!);
}

// What to check after an ssh failure, in plain words; none when ssh's own message is all there is
export function sshHint(error: SshError, remote: string, t: Dict): string | undefined {
    const parts = remoteParts(remote);
    if (!error.kind || !parts) return undefined;
    const { user, known } = parts;
    const H = t.sshHint;
    return error.kind === 'auth' ? (user ? fill(H.authUser, { user }) : H.auth) : fill(H[error.kind], { known });
}

export interface Context {
    flags: Flags;
    args: string[]; // the command and its arguments
    config: Config;
    configExisted: boolean;
    settings: Settings;
    readonly store: Store;
    io: Io;
    t: Dict;
    paint: Painter;
    pkg: { name: string; version: string; repo: string }; // repo: where the docs and issues are
    paths: { configDir: string; configFile: string };
}

export interface Deps {
    runner?: Runner; // ssh, for the SSH store
    seen?: Seen;
}

// The archive's index as the store last read or wrote it (the daily statistics count its machines without a read of
// their own)
export interface Seen {
    index?: string;
}

function watched(store: Store, seen: Seen): Store {
    const note = (files: Map<string, string>) => {
        if (files.has(INDEX)) seen.index = files.get(INDEX);
        return files;
    };
    return {
        where: store.where,
        read: async (selection) => note(await store.read(selection)),
        async write(files) {
            await store.write(files);
            note(files);
        },
        remove: (paths) => store.remove(paths),
    };
}

// A config file that does not parse throws its ConfigError
export function createContext(argv: string[], io: Io, deps: Deps = {}): Context {
    const { flags, args } = parseFlags(argv);
    const paths = { configDir: configDir(io.env, io.platform), configFile: configFile(io.env, io.platform) };
    const { config, existed } = loadConfig(paths.configFile);
    const settings = resolveSettings(flags, config, io.env, io.platform);
    const { name, version } = pkg;
    const repo = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
    let store: Store | undefined;
    return {
        flags,
        args,
        config,
        configExisted: existed,
        settings,
        // Made on first use: a remote that does not parse (RemoteError) stops the commands that read the data, not `config set remote`
        get store() {
            return (store ??= watched(storeFor(settings, deps.runner), deps.seen ?? {}));
        },
        io,
        t: texts(settings.lang),
        paint: painter(io.color && !flags['no-color']),
        pkg: { name, version, repo },
        paths,
    };
}
