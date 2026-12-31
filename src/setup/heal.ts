// A schedule or hook whose node or script is gone (a Node upgrade under nvm, a reinstall elsewhere) is pointed
// at this copy again: only in a terminal, never from the schedule or the hook (both pass --quiet; Windows' task runs
// in a hidden console, which looks like a terminal), only from an installed package, and only the one that is broken.
// One that still works is left alone, even when it starts another installation; a hook that starts this one gets the
// command this version writes.
import { homeDir } from '../cli/config.ts';
import type { Context } from '../cli/context.ts';
import { installMethod } from '../cli/update.ts';
import { fill } from '../i18n/index.ts';
import { claudeSettingsFiles, hookRunner, hookShell, installHook } from './hook.ts';
import { gone } from './runners.ts';
import { installSchedule, scheduledRunner, type Exec, type Runner, type System } from './schedule.ts';

export interface HealDeps {
    runner: Runner; // this copy
    exec: Exec;
    uid: number;
}

// The lines it printed
export function heal(ctx: Context, deps: HealDeps): string[] {
    const { io, t } = ctx;
    if (!io.interactive || ctx.flags.quiet || ctx.flags['from-hook'] || !['npm', 'yarn', 'pnpm'].includes(installMethod(deps.runner.script))) return [];
    const home = homeDir(io.env, io.platform);
    const sys: System = { platform: io.platform, home, env: io.env, uid: deps.uid, exec: deps.exec };
    const lines: string[] = [];
    const missing = gone(scheduledRunner(sys));
    if (missing) {
        const r = installSchedule(sys, deps.runner, t);
        lines.push(r.ok ? fill(t.heal.schedule, { path: missing, what: r.what }) : fill(t.setup.scheduleFailed, { reason: r.what }));
    }
    const shell = hookShell(io.platform, io.env);
    const slashed = (r: Runner) => [r.node, r.script].map((p) => p.replace(/\\/g, '/')).join(' ');
    for (const file of claudeSettingsFiles(ctx.settings.claudeDirs, io.env, home)) {
        const runner = hookRunner(file);
        const path = gone(runner);
        // this installation's own hook, written before --from-hook or for another shell, is brought up to date without a word
        if (!path) {
            if (runner && slashed(runner) === slashed(deps.runner)) installHook(deps.runner, file, shell);
            continue;
        }
        installHook(deps.runner, file, shell);
        lines.push(fill(t.heal.hook, { path, file }));
    }
    for (const line of lines) io.err(line);
    return lines;
}
