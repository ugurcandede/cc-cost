// `cc-cost update`: installs the newest version with the package manager that installed this copy.
import { fill } from '../../i18n/index.ts';
import type { Exec } from '../../setup/schedule.ts';
import type { Context } from '../context.ts';
import { installMethod, isNewer, latestVersion, updateCache, updateCommand, type LatestOptions } from '../update.ts';

export interface UpdateDeps {
    script: string; // this copy's script, resolved
    exec: Exec;
    fetch?: LatestOptions['fetch']; // the registry, with a 3 s timeout, by default
}

// The exit code
export async function update(ctx: Context, deps: UpdateDeps): Promise<number> {
    const U = ctx.t.update;
    const out = (s: string) => {
        if (!ctx.flags.quiet) ctx.io.out(s);
    };
    const method = installMethod(deps.script);
    if (method === 'ephemeral' || method === 'unknown') {
        out(method === 'ephemeral' ? fill(U.ephemeral, { pkg: ctx.pkg.name }) : fill(U.manual, { path: deps.script }));
        return 0;
    }
    let latest: string;
    try {
        // forced: a version, or a throw
        latest = (await latestVersion(ctx.pkg.name, updateCache(ctx.paths.configDir), { fetch: deps.fetch, now: ctx.io.now(), force: true }))!;
    } catch {
        ctx.io.err(U.checkFailed);
        return 1;
    }
    if (!isNewer(latest, ctx.pkg.version)) {
        out(fill(U.upToDate, { current: ctx.pkg.version }));
        return 0;
    }
    const args = updateCommand[method](ctx.pkg.name);
    const command = args.join(' ');
    out(fill(U.running, { latest, command }));
    // npm, yarn and pnpm are .cmd files on Windows, which only a shell starts; the command line is fixed, no user input.
    // Their progress shows as it happens: an install of several seconds with nothing on screen looks hung.
    const [cmd, ...rest] = ctx.io.platform === 'win32' ? [ctx.io.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', command] : args;
    const res = deps.exec(cmd!, rest, undefined, { inherit: true });
    if (res.status !== 0) {
        ctx.io.err(fill(U.failed, { code: String(res.status), command }));
        return 1;
    }
    out(fill(U.done, { latest }));
    return 0;
}
