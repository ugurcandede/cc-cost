// `cc-cost status`: the settings, every machine in the data folder, this machine's accounts, the schedule and the
// hook. A server that cannot be reached, or whose address does not parse, is said on stderr, and the rest is printed
// without its data.
import { ArchiveError } from '../../archive/files.ts';
import { loadArchive } from '../../archive/load.ts';
import { loadPrices } from '../../archive/prices.ts';
import { planPrice } from '../../core/plans.ts';
import { sourceName } from '../../core/pricing.ts';
import { fill } from '../../i18n/index.ts';
import { retentionDays } from '../../scan/folders.ts';
import { installed, major, type Installed } from '../../setup/runners.ts';
import type { Exec, Runner } from '../../setup/schedule.ts';
import { SshError } from '../../store/ssh.ts';
import { namedAccounts, planText } from '../accounts.ts';
import { analyticsState, stateText } from '../analytics.ts';
import { homeDir } from '../config.ts';
import { RemoteError, type Context } from '../context.ts';
import { message } from '../data.ts';
import { shortDate, shortDay, tilde } from '../format.ts';
import { say } from './reports.ts';

export interface StatusDeps {
    self: Runner; // this installation
    exec: Exec;
    uid: number;
}

// The exit code
export async function status(ctx: Context, deps: StatusDeps): Promise<number> {
    const { settings, config, io, t, paint, flags } = ctx;
    const St = t.status;
    let files = new Map<string, string>();
    try {
        files = await ctx.store.read('all');
    } catch (e) {
        if (!(e instanceof SshError || e instanceof RemoteError)) throw e;
        io.err(message(e, ctx));
    }
    const { snaps, old, problems } = loadArchive(files);
    const prices = await loadPrices(files, { machine: settings.machine ?? '', now: io.now(), offline: true });

    // Each account read here, once, with the name it has here, else on another machine, else its folder's; and the
    // plan given to it here, else the one in its login
    const accounts = namedAccounts(settings.claudeDirs, settings.machine ?? '', snaps, config.accounts)
        .map((a) => ({ name: a.name, given: config.accounts?.[a.id] ?? { plan: a.plan } }));
    const home = homeDir(io.env, io.platform);
    // The schedule, and of the hooks the first account without one, else the first that runs another installation
    const [schedule, ...hooks] = installed({ platform: io.platform, home, env: io.env, uid: deps.uid, exec: deps.exec }, settings.claudeDirs, deps.self) as [Installed, ...Installed[]];
    const hook = hooks.find((h) => !h.installed) ?? hooks.find((h) => !h.self) ?? hooks[0]!;
    const version = (r: Installed) => (typeof r.version === 'string' ? r.version : null);
    const analytics = analyticsState(ctx);
    const info = {
        version: ctx.pkg.version,
        config: ctx.paths.configFile,
        syncDir: settings.dataDir ?? '',
        remote: settings.remote ?? '',
        machine: settings.machine ?? null,
        machineId: settings.machineId ?? null,
        machines: snaps.map((s) => ({ name: s.machine, updated: s.updated, days: new Set(s.rows.map((r) => r.d)).size })),
        old,
        problems,
        claudeDirs: settings.claudeDirs,
        accounts: accounts.map(({ name, given }) => ({ name, plan: given.plan ?? null, price: planPrice(given.plan, given.price) ?? null })),
        retentionDays: retentionDays(settings.claudeDirs),
        // installed by any version
        schedule: schedule.installed ?? null, // null: the scheduler did not say in time
        hook: hooks.every((h) => h.installed),
        scheduleVersion: version(schedule),
        hookVersion: version(hook),
        scheduleThis: schedule.self,
        hookThis: hook.self,
        prices: { source: prices.table.source, date: prices.table.date },
        analytics: { on: analytics.on, reason: analytics.reason ?? null },
    };
    if (flags.json) {
        say(ctx, JSON.stringify(info, null, 2));
        return 0;
    }

    const now = io.now();
    const when = (iso: string) => (iso ? shortDate(iso, now, t, settings.timezone) : '–');
    const short = (p: string) => tilde(p, home);
    // installed only when it runs this installation; otherwise which cc-cost it runs, and from where
    const mark = (r: Installed) => {
        if (r.self) return paint('green', '✓ ') + St.yes;
        if (r.installed === undefined) return paint('yellow', '? ') + St.unknown;
        if (!r.installed) return paint('red', '✗ ') + St.no;
        const v = major(r.version);
        const runs = v !== undefined && v < 3 ? fill(St.oldVersion, { version: String(r.version) }) : St.other;
        return paint('red', '✗ ') + runs + (r.runner ? ` (${short(r.root ?? r.runner.script)})` : '');
    };
    const pairs: [string, string][] = [
        [St.version, info.version],
        [St.config, short(info.config) + (ctx.configExisted ? '' : ' (–)')],
        [St.syncDir, short(info.syncDir) || '–'],
        [St.remote, info.remote || St.none],
        [St.machine, info.machine ?? '–'],
        [St.machineId, info.machineId ?? '–'],
        [St.machines, info.machines.map((m) => fill(St.machineLine, { name: m.name, updated: when(m.updated), days: m.days })).join('\n') || St.none],
        ...(old.length ? [[St.old, old.join(', ')] as [string, string]] : []),
        ...(problems.length ? [[St.problems, problems.map((p) => message(new ArchiveError(p.kind, { file: p.file }), ctx)).join('\n')] as [string, string]] : []),
        [St.claudeDirs, info.claudeDirs.map(short).join('\n') || St.none],
        [St.accounts, accounts.map(({ name, given }) => `${name}: ${planText(t, paint, given)}`).join('\n') || St.none],
        [St.retention, fill(St.retentionValue, { n: info.retentionDays })],
        [St.scheduler, mark(schedule)],
        [St.hook, mark(hook)],
        [St.prices, `${sourceName(t, info.prices.source)}, ${shortDay(info.prices.date.slice(0, 10), now, t, settings.timezone)}`],
        [St.analytics, stateText(ctx)],
    ];
    const w = Math.max(...pairs.map(([k]) => k.length));
    for (const [k, v] of pairs) say(ctx, paint('dim', k.padEnd(w)) + '  ' + v.split('\n').join('\n' + ' '.repeat(w + 2)));
    return 0;
}
