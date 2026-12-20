// The command line: the flags, the command, and its exit code. bin.ts runs it on the real process, tests on a fake io.
import { ArchiveError } from '../archive/files.ts';
import { fill, texts } from '../i18n/index.ts';
import { heal } from '../setup/heal.ts';
import { Cancelled } from '../setup/prompt.ts';
import type { Exec, Runner } from '../setup/schedule.ts';
import { SshError } from '../store/ssh.ts';
import { afterCommand, honourDnt } from './analytics.ts';
import { config } from './commands/config.ts';
import { dashboard, type DashboardDeps } from './commands/dashboard.ts';
import { doctor } from './commands/doctor.ts';
import { forget } from './commands/forget.ts';
import { pricing } from './commands/pricing.ts';
import { report, REPORTS, TABLES, UsageError } from './commands/reports.ts';
import { setup } from './commands/setup.ts';
import { status } from './commands/status.ts';
import { summary } from './commands/summary.ts';
import { update } from './commands/update.ts';
import { ConfigError } from './config.ts';
import { createContext, parseFlags, RemoteError, type Context, type Deps, type Io, type Seen } from './context.ts';
import { message } from './data.ts';

export interface RunDeps extends Deps, DashboardDeps {
    self: Runner; // this copy: node and script, resolved; healing and `update` point at it
    exec: Exec;
    uid: number;
}

const COMMANDS = ['', 'sync', 'update', 'pricing', 'status', 'config', 'forget', 'setup', 'doctor', 'report', ...REPORTS];

export async function run(argv: string[], io: Io, deps: RunDeps): Promise<number> {
    // the archive's index as the command reads or writes it, through every context of this run, for the statistics
    const seen: Seen = {};
    const reload = () => createContext(argv, io, { ...deps, seen });
    let ctx: Context;
    try {
        ctx = reload();
    } catch (e) {
        // parseArgs' own message for an unknown option or a missing value
        if ((e as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')) {
            io.err((e as Error).message);
            return 1;
        }
        if (!(e instanceof ConfigError)) throw e;
        // the config's language is not known: the flag's, else English
        io.err(fill(texts(parseFlags(argv).flags.lang ?? 'en').configInvalid, { file: e.file }));
        return 1;
    }
    const { flags, t, pkg } = ctx;
    if (flags.help) {
        io.out(fill(t.help, { version: pkg.version, url: pkg.repo }));
        return 0;
    }
    if (flags.version) {
        io.out(pkg.version);
        return 0;
    }
    const [cmd = ''] = ctx.args;
    const refuse = (text: string) => (io.err(text), 1);
    if (flags.json && flags.csv) return refuse(fill(t.conflict, { a: '--json', b: '--csv' }));
    if (flags.csv && !TABLES.includes(cmd)) return refuse(t.csvUnsupported);
    if (!COMMANDS.includes(cmd)) return refuse(fill(t.unknownCommand, { cmd }));

    // doctor changes nothing: not healed before it, not counted after it
    if (cmd === 'doctor') return await command(cmd, ctx, deps, reload);
    // DO_NOT_TRACK saved before the command, whose own saves start from it
    honourDnt(ctx);
    // only in a terminal; setup installs or removes them itself
    if (cmd !== 'setup') heal(ctx, { runner: deps.self, exec: deps.exec, uid: deps.uid });
    const code = await command(cmd, ctx, deps, reload);
    await afterCommand(reload, cmd || 'summary', { exec: deps.exec, index: seen.index });
    return code;
}

async function command(cmd: string, ctx: Context, deps: RunDeps, reload: () => Context): Promise<number> {
    const { flags, t, io } = ctx;
    const refuse = (text: string) => (io.err(text), 1);
    try {
        if (cmd === '' || cmd === 'sync') return await summary(ctx, deps);
        if (cmd === 'update') return await update(ctx, { script: deps.self.script, exec: deps.exec, fetch: deps.fetch });
        if (cmd === 'pricing') return await pricing(ctx, deps);
        if (cmd === 'status') return await status(ctx, deps);
        if (cmd === 'config') return await config(ctx, deps, reload);
        if (cmd === 'setup') return await setup(ctx, deps, reload);
        if (cmd === 'forget') return await forget(ctx);
        if (cmd === 'doctor') return await doctor(ctx, deps);
        if (cmd === 'report') return await dashboard(ctx, deps);
        return await report(ctx, deps);
    } catch (e) {
        // on stderr: stdout stays clean for --json
        if (e instanceof Cancelled) {
            if (!flags.quiet) io.err(t.cancelled);
            return 0;
        }
        if (e instanceof UsageError) return refuse(e.message);
        if (e instanceof ArchiveError || e instanceof SshError || e instanceof RemoteError) return refuse(message(e, ctx));
        throw e;
    }
}
