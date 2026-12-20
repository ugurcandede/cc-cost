// `cc-cost forget <machine>`: another machine's files removed from the data folder, after a confirmation in a
// terminal, or with --yes. This machine's own name is refused in the store its syncs write to: it would come back with
// the next sync.
import { ArchiveError } from '../../archive/files.ts';
import { forgetMachine } from '../../archive/manage.ts';
import { fill } from '../../i18n/index.ts';
import { Cancelled, select } from '../../setup/prompt.ts';
import { resolveSettings, samePlace, type Context } from '../context.ts';
import { say, UsageError } from './reports.ts';

// The exit code
export async function forget(ctx: Context): Promise<number> {
    const { t, io, flags, paint } = ctx;
    const F = t.forget;
    const name = ctx.args[1];
    if (!name) throw new UsageError(F.usage);
    // in another store than the configured one (--sync-dir: one the data moved away from), the next sync does not bring it back
    const configured = resolveSettings({}, ctx.config, io.env, io.platform);
    if (name === ctx.settings.machine && samePlace(ctx.settings, configured, io.platform)) throw new UsageError(fill(F.own, { machine: name }));
    if (!flags.yes) {
        if (!io.interactive) throw new UsageError(F.needsYes);
        const n = (await forgetMachine(ctx.store, name, { dryRun: true })).length;
        // Nothing to remove: no question, and the removal below says so
        if (n) {
            const yesNo = [{ label: t.setup.yes, value: true }, { label: t.setup.no, value: false }];
            const answer = await select({ input: io.input, output: io.output, paint }, [fill(F.confirm, { machine: name, n })], t.setup.keys, yesNo, 1);
            if (!answer.value) throw new Cancelled();
        }
    }
    const removed = await forgetMachine(ctx.store, name);
    if (!removed.length) throw new ArchiveError('unknown', { machine: name });
    say(ctx, fill(F.done, { machine: name, n: removed.length }));
    return 0;
}
