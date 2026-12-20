import fs from 'node:fs';
import path from 'node:path';
import { configFile, saveConfig, type Config } from '../../src/cli/config.ts';
import type { Io } from '../../src/cli/context.ts';
import { run, type RunDeps } from '../../src/cli/main.ts';
import { sync as sync20 } from '../v2/sync.ts';
import { tempDir } from '../tmp.ts';

// run() on a home of its own: the data folder and Claude folders named in the environment, a fixed clock, no network,
// no terminal unless asked, no statistics. Each cli() call is a new run, as from a shell.

export const NOW = new Date('2026-09-12T12:00:00Z');

// Throws on any use: a run without a terminal must never read or draw on one
const untouchable = new Proxy({}, {
    get(_, key) {
        throw new Error(`the terminal was used: ${String(key)}`);
    },
}) as Io['input'] & Io['output'];

export const noFetch = async (url: string): Promise<string> => {
    throw new Error(`no network in tests: ${url}`);
};

export function world({ config, claude = [], data = tempDir('cc-cost-data-') }: { config?: Config; claude?: string[]; data?: string } = {}) {
    const home = tempDir('cc-cost-home-');
    const env: Io['env'] = {
        HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), APPDATA: path.join(home, 'AppData'),
        CC_COST_DIR: data, CLAUDE_CONFIG_DIR: claude.join(','), CC_COST_TASK: 'cc-cost-test',
        CI: '1', // no anonymous statistics: nothing recorded, nothing said (test/cli/analytics.test.ts turns them on)
    };
    const file = configFile(env, 'linux');
    if (config) saveConfig(file, config);
    return { home, env, data, file, configDir: path.dirname(file) };
}
export type World = ReturnType<typeof world>;

export interface CliOptions {
    deps?: Partial<RunDeps>;
    io?: Partial<Io>;
}

export async function cli(w: World, argv: string[], opts: CliOptions = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = {
        out: (s) => out.push(s), err: (s) => err.push(s), env: w.env, platform: 'linux', now: () => NOW,
        interactive: false, color: false, input: untouchable, output: untouchable, ...opts.io,
    };
    const deps: RunDeps = {
        // a checkout: healing leaves it alone
        self: { node: '/usr/bin/node', script: path.join(w.home, 'src', 'cli', 'bin.ts') },
        exec: () => {
            throw new Error('no process in tests');
        },
        // no built page, no browser, no server: a test that needs one passes its own
        pageFiles: () => undefined,
        launch: () => {
            throw new Error('no browser in tests');
        },
        listen: () => {
            throw new Error('no server in tests');
        },
        after: () => {
            throw new Error('no timer in tests');
        },
        uid: 501, hostname: () => 'test-host', fetch: noFetch, ...opts.deps,
    };
    const code = await run(argv, io, deps);
    return { code, out: out.join('\n'), err: err.join('\n') };
}

// A data folder holding what 2.0 wrote for a machine: its header and month files
export async function data20(machine: string, claude: string, data = tempDir('cc-cost-data-')) {
    await sync20({ syncDir: data, machine, lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [claude] });
    return data;
}

// Every file of a folder with its text, to see that nothing changed
export function snapshot(dir: string): Record<string, string> {
    const files: Record<string, string> = {};
    for (const f of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
        const p = path.join(dir, f);
        if (fs.statSync(p).isFile()) files[f] = fs.readFileSync(p, 'utf8');
    }
    return files;
}
