// `cc-cost setup`: the questions in a terminal (their defaults without one), saved, then the first sync, the page
// written if due, and the summary with where the page is. `setup --remove` takes the schedule and the hook away.
import { ArchiveError } from '../../archive/files.ts';
import { fill } from '../../i18n/index.ts';
import { summary } from '../../reports/reports.ts';
import { removeAutomation, setup as ask, wizard, type WizardDeps } from '../../setup/wizard.ts';
import { SshError } from '../../store/ssh.ts';
import { recordSetup } from '../analytics.ts';
import type { Context } from '../context.ts';
import { message, type SyncDeps } from '../data.ts';
import { pageWhere, writePage, type PageDeps } from '../page.ts';
import { load, problems, say } from './reports.ts';

// The exit code. `reload` makes the context again from the saved config.
export async function setup(ctx: Context, deps: WizardDeps & SyncDeps & PageDeps, reload: () => Context): Promise<number> {
    const { flags } = ctx;
    const w = wizard(ctx, deps, reload);
    if (flags.remove) {
        await removeAutomation(w);
        return 0;
    }
    const asked = await ask(w, { lang: flags.lang, syncDir: flags['sync-dir'], schedule: !flags['no-schedule'], hook: !flags['no-hook'] });
    if (asked !== 'saved') return asked === 'refused' ? 1 : 0;
    recordSetup(w.ctx, deps.exec);
    const { t, paint, io } = w.ctx;
    say(w.ctx, '\n' + t.setup.firstSync);
    const page = deps.pageFiles();
    let d;
    try {
        d = await load(w.ctx, deps);
        if (d.synced && page) await writePage(w.ctx, page, d.files);
    } catch (e) {
        // said here, in the words of the place just saved (main's context is the one before setup)
        if (!(e instanceof ArchiveError || e instanceof SshError)) throw e;
        io.err(message(e, w.ctx));
        return 1;
    }
    if (d.synced) say(w.ctx, fill(t.scanned, { machine: d.synced.machine, files: d.synced.files, dupes: d.synced.duplicates }));
    say(w.ctx, '\n' + (d.rows.length ? summary(t, paint, d.rows) : t.noData));
    say(w.ctx, '\n' + (page ? fill(t.dashboard, { file: pageWhere(w.ctx) }) : t.pageNotBuilt));
    problems(w.ctx, d);
    return 0;
}
