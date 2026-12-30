// `cc-cost doctor`: what is wrong with this machine's schedule and hook and with the data folder, grouped, each
// finding with what to do. It changes nothing (main.ts does not heal before it) and exits 0 whatever it finds, an
// unreachable server or one whose address does not parse included.
import { OLD_PRICING, copyOf, headerPath, oldHeaderPath, validMachine } from '../../archive/files.ts';
import { loadArchive, type Problem } from '../../archive/load.ts';
import { loadPrices } from '../../archive/prices.ts';
import { priceRows } from '../../core/aggregate.ts';
import { UNKNOWN } from '../../core/types.ts';
import { fill } from '../../i18n/index.ts';
import { installed, major } from '../../setup/runners.ts';
import { schedulerMissing, type Exec, type Runner } from '../../setup/schedule.ts';
import { SshError } from '../../store/ssh.ts';
import { homeDir } from '../config.ts';
import { RemoteError, type Context } from '../context.ts';
import { message } from '../data.ts';
import { int, shortDate, shortDay, tilde } from '../format.ts';
import { installMethod } from '../update.ts';
import { say } from './reports.ts';

export interface DoctorDeps {
    self: Runner; // this installation: what setup points the schedule and the hook at
    exec: Exec;
    uid: number;
}


type Level = 'problem' | 'warning' | 'note';
const GROUPS = ['mac', 'machines', 'data', 'prices'] as const;
type Group = (typeof GROUPS)[number];
// The JSON of one check, as 2.0's doctor gave it
type Raw = { check: string; [detail: string]: unknown };
// One finding as printed: a mark, a title, lines under it and what to do
interface Entry {
    group: Group;
    level: Level;
    title: string;
    detail: string[];
    action?: string;
    raw: Raw[];
}
const RANK: Level[] = ['note', 'warning', 'problem'];
const MARK = { problem: ['red', '✗'], warning: ['yellow', '!'], note: ['dim', 'i'] } as const;
const problemLevel = (p: Problem): Level => (p.kind === 'missing' ? 'warning' : 'problem');
// The machine a file of the archive belongs to: its header in either form, or anything in its folder
const machineOf = (file: string) => {
    const m = /^machines\/(?:([^/]+)\/|(.+)\.(?:cc-cost|json)$)/.exec(file);
    const name = m?.[1] ?? m?.[2];
    return name && validMachine(name) ? name : undefined;
};

// The exit code
export async function doctor(ctx: Context, deps: DoctorDeps): Promise<number> {
    const { io, settings, t, flags, paint } = ctx;
    const D = t.doctor;
    const home = homeDir(io.env, io.platform);
    const now = io.now();
    const entries: Entry[] = [];
    // A file that does not load, and what to do about it; loadArchive gives only these kinds
    const fact = (p: Problem) => `${p.file}: ${D.problem[p.kind as keyof typeof D.problem]}`;
    const fix = (p: Problem) => D.problemDo[p.kind as keyof typeof D.problemDo];

    // 1, 2: the schedule and each account's hook start a node and a script that exist, of cc-cost 3 or later by a
    // version that can be read. Each package folder is shown once, and setup is said once with what to uninstall.
    const mac: (Entry & { root?: string })[] = [];
    const sys = { platform: io.platform, home, env: io.env, uid: deps.uid, exec: deps.exec };
    const runs = installed(sys, settings.claudeDirs, deps.self);
    for (const r of runs) {
        if (!r.runner) continue;
        const what = r.runs === 'schedule' ? D.schedule : D.hook;
        const where = r.runs === 'schedule' ? { runs: 'schedule' } : { runs: 'hook', file: r.file };
        const file = r.file ? [tilde(r.file, home)] : [];
        const entry = (title: string, raw: Raw, shown: string, root?: string) =>
            mac.push({ group: 'mac', level: 'problem', title, detail: [...file, tilde(shown, home)], raw: [raw], root });
        if (r.gone) {
            entry(fill(D.missing, { what }), { check: 'missing', ...where, path: r.gone }, r.gone);
            continue;
        }
        const raw = { check: 'oldVersion', ...where, script: r.runner.script, version: r.version };
        const shown = r.root ?? r.runner.script;
        const v = major(r.version);
        if (v === undefined) entry(fill(D.unknownVersion, { what }), raw, shown);
        else if (v < 3) entry(fill(D.oldVersion, { what, version: String(r.version) }), raw, shown, shown);
    }
    mac.forEach((e, i) => {
        const seen = mac.slice(0, i).some((b) => b.root === e.root);
        if (e.root && seen) e.detail.pop(); // the package folder, shown above
        // the uninstall said with the first finding of a package older than 3
        if (e.root && !seen) {
            const script = e.raw[0]!.script as string;
            // a global install under nvm belongs to its Node: npm removes it only with that Node active
            const node = /[\\/]\.nvm[\\/]versions[\\/]node[\\/]([^\\/]+)[\\/]/.exec(script)?.[1];
            const how = installMethod(script) !== 'npm' ? D.uninstallOther : node ? D.uninstallNvm : D.uninstallNpm;
            e.action = fill(how, { pkg: ctx.pkg.name, node: node ?? '', version: String(e.raw[0]!.version).replace(/^(\d+\.\d+)\..*/, '$1') });
        } else e.action = i === 0 ? D.setup : fill(mac.length === 2 ? D.setupBoth : D.setupAll, { n: mac.length });
        entries.push(e);
    });
    // 2b: no schedule at all once setup has run (declined, or the system has no scheduler): a note, since the hook
    // alone keeps the data current while Claude Code is used; setup is the remedy only where a scheduler can be used
    if (runs[0]!.installed === undefined)
        entries.push({ group: 'mac', level: 'note', title: D.scheduleUnknown, detail: [], action: D.scheduleUnknownDo, raw: [{ check: 'scheduleUnknown' }] });
    else if (ctx.config.setup && !runs[0]!.installed) {
        const reason = schedulerMissing(sys, t);
        // what keeps it current instead: the hook, when one of ours is there (setup --remove leaves setup set)
        const hooked = runs.slice(1).some((r) => r.installed);
        entries.push({
            group: 'mac', level: 'note', title: hooked ? D.noSchedule : D.noScheduleNoHook, detail: [],
            action: reason ? fill(hooked ? D.noSchedulerDo : D.noSchedulerNoHookDo, { reason }) : D.noScheduleDo,
            raw: [{ check: 'noSchedule', ...(reason && { reason }) }],
        });
    }

    // A server that cannot be reached, or whose address does not parse, is a finding too: the checks above still stand
    let data: [Map<string, string>, Map<string, string>] | undefined;
    try {
        data = [await ctx.store.read('all'), await ctx.store.read('backup')];
    } catch (e) {
        if (!(e instanceof SshError || e instanceof RemoteError)) throw e;
        // ssh's own words, with the hint under them; for an address that does not parse, the localized line
        const [title, ...detail] = message(e, ctx).split('\n');
        const reason = e instanceof RemoteError ? message(e, ctx) : e.message;
        entries.push({ group: 'data', level: 'problem', title: title!, detail: detail.map((l) => l.trim()), raw: [{ check: 'server', remote: settings.remote, reason }] });
    }
    if (data) {
        const [files, backup] = data;
        const { snaps, old, problems } = loadArchive(files);

        // 3, 4, 5: one entry per machine: not converted yet, holding another's sessions, a file of it that does not load
        const machines = new Map<string, { old?: boolean; stale?: string; shared: string[]; problems: Problem[]; raw: Raw[] }>();
        const of = (name: string) => machines.get(name) ?? machines.set(name, { shared: [], problems: [], raw: [] }).get(name)!;
        // One machine counted under two names (a ghost) holds the other's sessions; cc-cost.mjs totals (UNKNOWN) and a
        // call without a session id have none. The one updated last is still syncing and is kept; a header without a
        // date counts as the oldest.
        const sessions = snaps.map((s) => ({ ...s, ids: new Set(s.rows.map((r) => r.s).filter((id) => id && id !== UNKNOWN)) }));
        sessions.forEach((a, i) => {
            for (const b of sessions.slice(i + 1)) {
                const n = [...a.ids].filter((id) => b.ids.has(id)).length;
                if (!n) continue;
                const [keep, drop] = (a.updated ?? '') > (b.updated ?? '') ? [a, b] : [b, a];
                const m = of(drop.machine);
                m.shared.push(fill(D.sharedSessions, { n, keep: keep.machine }));
                m.raw.push({ check: 'sharedSessions', machines: [a.machine, b.machine], updated: [a.updated, b.updated], sessions: n, keep: keep.machine });
            }
        });
        for (const machine of old) {
            const m = of(machine);
            m.old = true;
            m.raw.push({ check: 'oldForm', machine });
        }
        // converted, then a cc-cost 2 copy there kept writing its old files: their header newer than the new one
        for (const s of snaps) {
            const text = files.get(oldHeaderPath(s.machine));
            if (text === undefined || !files.has(headerPath(s.machine))) continue;
            let written: unknown;
            try {
                written = JSON.parse(text)?.updated;
            } catch {
                continue; // a problem of its own, named below
            }
            if (typeof written !== 'string' || written <= (s.updated ?? '')) continue;
            const m = of(s.machine);
            m.stale = written;
            m.raw.push({ check: 'oldStillWrites', machine: s.machine, updated: s.updated, oldUpdated: written });
        }
        const loose: Problem[] = [];
        for (const p of problems) {
            const name = machineOf(p.file);
            if (!name) {
                loose.push(p);
                continue;
            }
            of(name).problems.push(p);
            of(name).raw.push({ check: 'problem', file: p.file, kind: p.kind });
        }
        for (const machine of [...machines.keys()].sort()) {
            const m = machines.get(machine)!;
            const updated = snaps.find((s) => s.machine === machine)?.updated;
            const head = m.stale ? [fill(D.stillWrites, { when: shortDate(m.stale, now, t, settings.timezone) })]
                : [m.old && D.oldForm, updated && fill(D.lastUpdate, { when: shortDate(updated, now, t, settings.timezone) })].filter((s) => !!s);
            const facts = [...(head.length ? [head.join(', ')] : []), ...m.shared, ...m.problems.map(fact)];
            const last = facts.length - 1;
            const detail = facts.slice(1).map((f, i) => (i + 1 === last ? fill(D.and, { fact: f }) : f + ','));
            const levels: Level[] = [...(m.old || m.stale || m.shared.length ? ['warning' as const] : []), ...m.problems.map(problemLevel)];
            const level = RANK[Math.max(...levels.map((l) => RANK.indexOf(l)))]!;
            const action = m.shared.length ? fill(D.forget, { machine }) : m.problems.length ? fix(m.problems[0]!) : m.stale ? D.stillWritesDo : fill(D.oldFormDo, { machine });
            entries.push({ group: 'machines', level, title: `${machine} — ${facts[0]}` + (last ? ',' : ''), detail, action, raw: m.raw });
        }

        // 6: files of the data folder that are no machine's, copies of the archive's files (one entry per original
        // file), and the 2.0 files the conversion kept, by the folders' dates
        for (const p of loose) {
            entries.push({ group: 'data', level: problemLevel(p), title: fact(p), detail: [], action: fix(p), raw: [{ check: 'problem', file: p.file, kind: p.kind }] });
        }
        const copies = new Map<string, string[]>();
        // known by what they say they are (copyOf): the readers leave them out, so they are named here
        for (const f of [...files.keys()].sort()) {
            const of = copyOf(files, f);
            if (of) copies.set(of, [...(copies.get(of) ?? []), f]);
        }
        for (const file of [...copies.keys()].sort()) {
            const list = copies.get(file)!;
            const n = list.length;
            entries.push({
                group: 'data', level: 'warning', title: fill(D.conflicts, { n, file }),
                detail: [list[0]! + (n > 1 ? '  ' + fill(D.more, { n: n - 1 }) : '')],
                action: fill(D.conflictsDo, { n, file }), raw: list.map((f) => ({ check: 'conflict', file: f })),
            });
        }
        if (backup.size) {
            const dates = [...new Set([...backup.keys()].map((p) => p.split('/')[1]!))].sort();
            const days = [...new Set(dates.map((d) => shortDay(d.slice(0, 10), now, t, settings.timezone)))];
            const bytes = [...backup.values()].reduce((n, text) => n + Buffer.byteLength(text), 0);
            entries.push({
                group: 'data', level: 'note', title: fill(D.backup, { dates: days.join(', '), size: int(Math.ceil(bytes / 1024)) }),
                detail: [], action: D.backupDo, raw: [{ check: 'backup', dates, bytes }],
            });
        }

        // 7: models left out of every total
        const { table, carry } = await loadPrices(files, { machine: settings.machine ?? '', now, offline: true });
        const unknown = [...priceRows(snaps, table).unknown].sort();
        if (unknown.length) {
            entries.push({
                group: 'prices', level: 'warning', title: fill(D.unpriced, { n: unknown.length, models: unknown.join(', ') }),
                detail: [], action: fill(D.unpricedDo, { model: unknown[0]! }), raw: unknown.map((model) => ({ check: 'unpriced', model })),
            });
        }

        // 2.0's list of machines and pricing.json, once no machine is in the 2.0 form or still written by a cc-cost 2;
        // pricing.json once a sync has nothing left to copy from it (its prices in pricing.cc-cost, its table in a newer one)
        const leftovers = old.length || [...machines.values()].some((m) => m.stale) ? [] : ['machines/index.json', ...(carry ? [] : [OLD_PRICING])].filter((f) => files.has(f));
        if (leftovers.length) {
            entries.push({
                group: 'data', level: 'note', title: fill(D.leftovers, { n: leftovers.length, files: leftovers.join(', ') }),
                detail: leftovers.includes(OLD_PRICING) ? [D.leftoverPrices] : [], action: fill(D.leftoversDo, { n: leftovers.length }),
                raw: leftovers.map((file) => ({ check: 'leftover', file })),
            });
        }
    }

    // Findings are not a success: --quiet silences only the line that says all is well
    if (!entries.length) {
        say(ctx, flags.json ? '[]' : paint('green', '✓ ') + D.ok);
        return 0;
    }
    const sorted = GROUPS.flatMap((g) => entries.filter((e) => e.group === g));
    if (flags.json) {
        const found = sorted.flatMap(({ group, level, title, action, raw }) => raw.map((r) => ({ ...r, group, level, title, action })));
        io.out(JSON.stringify(found, null, 2));
        return 0;
    }
    const problemCount = sorted.filter((e) => e.level === 'problem').length;
    const noteCount = sorted.length - problemCount;
    const counts = [problemCount && fill(D.problems, { n: problemCount }), noteCount && fill(D.notes, { n: noteCount })].filter((s) => !!s);
    const groupName = (g: Group) => (g === 'mac' ? (io.platform === 'darwin' || io.platform === 'win32' ? D.groups[io.platform] : D.groups.other) : D.groups[g]);
    const lines = [paint('bold', fill(D.heading, { counts: counts.join(', ') }))];
    for (const g of GROUPS) {
        const group = sorted.filter((e) => e.group === g);
        if (!group.length) continue;
        lines.push('', paint('bold', groupName(g)));
        for (const e of group) {
            const [color, mark] = MARK[e.level];
            lines.push(`  ${paint(color, mark)} ${e.title}`, ...e.detail.map((d) => '      ' + d));
            if (e.action) lines.push(...e.action.split('\n').map((l, i) => (i ? '        ' : '      → ') + paint('bold', l)));
        }
    }
    io.out(lines.join('\n'));
    return 0;
}
