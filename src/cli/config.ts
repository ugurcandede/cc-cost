// The config file, ~/.config/cc-cost/config.json (%APPDATA%\cc-cost on Windows), where 2.0 kept it.
// Locations come from the environment and platform passed in, never from the process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccountMeta } from '../core/types.ts';

export interface Config {
    syncDir?: string; // the data folder: synced between machines (Dropbox, iCloud …) or this machine's own
    machine?: string; // this machine's name in the archive
    lang?: string;
    timezone?: string; // IANA zone used to split days; defaults to the system zone
    plan?: string; // key of PLANS, for usage synced before accounts were told apart; accounts carry their own
    anonymizeProjects?: boolean;
    pricing?: Record<string, number[]>; // cc-cost 1.x price overrides, copied into the data folder's prices
    remote?: string; // user@host:path of a server reached over ssh; the data lives there, not on this machine
    claudeDirs?: string[]; // Claude Code data folders, one per account; replaces the defaults and CLAUDE_CONFIG_DIR
    accounts?: Record<string, Omit<AccountMeta, 'folder'>>; // name, plan and price per account id
    unassigned?: string; // account id for rows synced before accounts were told apart
    machineId?: string; // this machine's id in the archive, kept across renames
    setup?: true; // setup has run, or a 2.0 installation was taken over
    renaming?: { from: string; to: string }; // written before a rename starts, removed when it is done
    reportPort?: number; // report --keep's port
    reportToken?: string; // report --keep's path, made once; shown once when report --keep starts, never by config, status or doctor
    analytics?: boolean; // false: no anonymous statistics (a run that sees DO_NOT_TRACK saves it)
}

export type Env = Record<string, string | undefined>;

// What `config set` takes: 2.0's keys, then report --keep's (reportToken only to "": a new one), then the statistics'.
// machineId, setup and renaming are cc-cost's own.
export const CONFIG_KEYS = ['syncDir', 'machine', 'lang', 'timezone', 'plan', 'anonymizeProjects', 'claudeDirs', 'remote', 'reportPort', 'reportToken', 'analytics'] as const;

// The home folder the environment names, as os.homedir() reads it, else the system account's
export const homeDir = (env: Env, platform: NodeJS.Platform) => (platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();

export function configDir(env: Env, platform: NodeJS.Platform): string {
    const home = homeDir(env, platform);
    if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'cc-cost');
    return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cc-cost');
}

export const configFile = (env: Env, platform: NodeJS.Platform) => path.join(configDir(env, platform), 'config.json');

// A config file that is there but cannot be used: never taken as empty, which would lose its settings on the next save
export class ConfigError extends Error {
    readonly file: string;
    constructor(file: string, cause?: unknown) {
        super(`${file} is not a valid config file`, { cause });
        this.file = file;
    }
}

export function loadConfig(file: string): { config: Config; existed: boolean } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { config: {}, existed: false };
        throw e;
    }
    let config: unknown;
    try {
        config = JSON.parse(text);
    } catch (e) {
        throw new ConfigError(file, e);
    }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new ConfigError(file);
    return { config: config as Config, existed: true };
}

// Write-then-rename: a run cut off midway leaves the old file whole. Readable by its owner only: it holds report
// --keep's path.
export function saveConfig(file: string, config: Config) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file + '.tmp', { force: true }); // one left by a run cut off keeps its mode
    fs.writeFileSync(file + '.tmp', JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}
