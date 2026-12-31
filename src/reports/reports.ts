import {
    agentOf, avgContext, byCost, cacheHitRatio, groupBy, localClock, modelLabel, totals, weekOf, type Account, type MachineLimit, type PricedHour,
    type PricedRow, type Totals,
} from '../core/aggregate.ts';
import { isBetaPlan, PLAN_NAMES } from '../core/plans.ts';
import { T } from '../core/types.ts';
import {
    blocksOf, hoursLeft, insightFigures, limitName, minuteLabel, planFigures, sessionGroups, sessionInfo, span, type InsightInput, type PlanLine,
} from '../core/view.ts';
import { beta, BETA, int, markBeta, table, tokens, usd, type Painter } from '../cli/format.ts';
import { fill, type Dict } from '../i18n/index.ts';

// Texts come in as `L` and colors as `paint`, from the command's context; the figures come from src/core/view.ts,
// which the page shares.

export { limitsInRange } from '../core/view.ts';
export type { InsightInput } from '../core/view.ts';

// A report is raw values plus how to show them; the terminal formats them, CSV keeps them raw.
export type Kind = 'text' | 'usd' | 'int' | 'tok' | 'pct' | 'x';
export type Cell = string | number;
export interface Report {
    cols: { title: string; kind: Kind }[];
    rows: Cell[][];
    foot?: Cell[];
    dim?: Set<number>;
}

const col = (title: string, kind: Kind) => ({ title, kind });
const FMT: Record<Kind, (v: number) => string> = {
    text: String, usd, int, tok: tokens, pct: (v) => v.toFixed(1) + '%', x: (v) => v.toFixed(1) + '×',
};

export function renderTable(paint: Painter, r: Report): string {
    const cell = (v: Cell, i: number) => (typeof v === 'number' ? FMT[r.cols[i]!.kind](v) : markBeta(paint, v));
    const left = r.cols.flatMap((c, i) => (c.kind === 'text' ? [i] : []));
    return table(paint, r.cols.map((c) => markBeta(paint, c.title)), r.rows.map((row) => row.map(cell)), { foot: r.foot?.map(cell), left, dim: r.dim });
}

const csvCell = (v: Cell) =>
    typeof v === 'number' ? String(Math.round(v * 1e4) / 1e4) : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
export const renderCsv = (r: Report) => [r.cols.map((c) => c.title), ...r.rows].map((row) => row.map(csvCell).join(',')).join('\n');

const round = (n: number) => Math.round(n * 1e4) / 1e4;
const pctOf = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);
// Totals always hold every counter
const at = (t: Totals, i: number) => t.t[i]!;
const writes = (t: Totals) => at(t, T.write5m) + at(t, T.write1h);

export function toJson(t: Totals) {
    return {
        cost: round(t.cost),
        costBreakdown: { input: round(t.c[0]), cacheWrite: round(t.c[1]), cacheRead: round(t.c[2]), output: round(t.c[3]), webSearch: round(t.c[4]) },
        inputTokens: at(t, T.input),
        cacheWrite5mTokens: at(t, T.write5m),
        cacheWrite1hTokens: at(t, T.write1h),
        cacheReadTokens: at(t, T.read),
        outputTokens: at(t, T.output),
        thinkingTokens: at(t, T.thinking),
        webSearches: at(t, T.webSearch),
        calls: at(t, T.calls),
        sessions: t.sessions.size,
        avgContext: Math.round(avgContext(t.t)),
        maxContext: at(t, T.maxContext),
    };
}

// ---------- periods

export type Period = 'daily' | 'weekly' | 'monthly';
export const PERIODS: Period[] = ['daily', 'weekly', 'monthly'];
const periodKey: Record<Period, (r: PricedRow) => string> = {
    daily: (r) => r.d,
    weekly: (r) => weekOf(r.d),
    monthly: (r) => r.d.slice(0, 7),
};
const byKey = (m: Map<string, Totals>) => [...m].sort((a, b) => a[0].localeCompare(b[0]));

export function periodReport(L: Dict, rows: PricedRow[], period: Period, opts: { breakdown?: boolean; flat?: boolean } = {}): Report {
    const c = L.col;
    const nums = (t: Totals): Cell[] => [at(t, T.input), at(t, T.output), writes(t), at(t, T.read), at(t, T.calls), t.cost];
    const numCols = [col(c.input, 'tok'), col(c.output, 'tok'), col(c.cacheWrite, 'tok'), col(c.cacheRead, 'tok'), col(c.calls, 'int'), col(c.cost, 'usd')];
    const label = col({ daily: c.date, weekly: c.week, monthly: c.month }[period], 'text');
    const groups = byKey(groupBy(rows, periodKey[period]));
    const models = (key: string) => byCost(groupBy(rows.filter((r) => periodKey[period](r) === key), modelLabel));

    // CSV wants one self-contained row per period and model rather than indented sub-rows
    if (opts.breakdown && opts.flat)
        return {
            cols: [label, col(c.model, 'text'), ...numCols],
            rows: groups.flatMap(([key]) => models(key).map(([m, t]) => [key, m, ...nums(t)])),
        };
    const body: Cell[][] = [];
    const dim = new Set<number>();
    for (const [key, t] of groups) {
        body.push([key, ...nums(t)]);
        if (opts.breakdown)
            for (const [m, mt] of models(key)) {
                dim.add(body.length);
                body.push(['  └ ' + m, ...nums(mt)]);
            }
    }
    return { cols: [label, ...numCols], rows: body, foot: [c.total, ...nums(totals(rows))], dim };
}

export function periodJson(rows: PricedRow[], period: Period, breakdown?: boolean) {
    return {
        [period]: byKey(groupBy(rows, periodKey[period])).map(([key, t]) => ({
            period: key,
            ...toJson(t),
            ...(breakdown && {
                models: byCost(groupBy(rows.filter((r) => periodKey[period](r) === key), modelLabel)).map(([m, mt]) => ({ model: m, ...toJson(mt) })),
            }),
        })),
        totals: toJson(totals(rows)),
    };
}

// ---------- dimensions

export type Dimension = 'models' | 'machines' | 'accounts' | 'projects' | 'agents' | 'skills' | 'mcp' | 'sessions';
export const DIMENSIONS: Dimension[] = ['models', 'machines', 'accounts', 'projects', 'agents', 'skills', 'mcp', 'sessions'];
// The main thread is "main" in data and filters, and a translated label on screen
const agentLabel = (L: Dict, key: string) => (key === 'main' ? L.dash.main : key);
// sessions are grouped by src/core/view.ts's sessionGroups
const dimensionKey = (L: Dict): Record<Exclude<Dimension, 'sessions'>, (r: PricedRow) => string> => ({
    models: modelLabel,
    machines: (r) => r.machine,
    accounts: (r) => r.accountName,
    projects: (r) => r.p,
    agents: agentOf,
    skills: (r) => r.k ?? L.dash.none,
    mcp: (r) => r.x ?? L.dash.none,
});
const singular: Record<Dimension, string> = {
    models: 'model', machines: 'machine', accounts: 'account', projects: 'project', agents: 'agent', skills: 'skill', mcp: 'mcp', sessions: 'session',
};

function dimensionGroups(L: Dict, rows: PricedRow[], dimension: Dimension, limit?: number) {
    const all = dimension === 'sessions' ? sessionGroups(rows) : byCost(groupBy(rows, dimensionKey(L)[dimension]));
    return limit ? all.slice(0, limit) : all;
}

// A machine's rows by account, costliest first
const byAccount = (rows: PricedRow[], machine: string) => byCost(groupBy(rows.filter((r) => r.machine === machine), (r) => r.accountName));

// flat: CSV's, one self-contained row per group, without the machines' account sub-rows
export function dimensionReport(L: Dict, rows: PricedRow[], dimension: Dimension, limit?: number, flat?: boolean): Report {
    const c = L.col;
    const groups = dimensionGroups(L, rows, dimension, limit);
    if (dimension === 'sessions')
        return {
            cols: [col(c.session, 'text'), col(c.project, 'text'), col(c.machine, 'text'), col(c.first, 'text'), col(c.last, 'text'),
                col(c.calls, 'int'), col(c.avgContext, 'tok'), col(c.cost, 'usd')],
            rows: groups.map(([id, t]) => {
                const { project, machine } = sessionInfo(rows, id);
                const { first, last } = span(t);
                return [id.slice(0, 8), project, machine, first, last, at(t, T.calls), avgContext(t.t), t.cost];
            }),
        };
    const grand = totals(rows);
    const name = { models: c.model, machines: c.machine, accounts: c.account, projects: c.project, agents: c.agent, skills: c.skill, mcp: c.mcp }[dimension];
    const nums = (t: Totals): Cell[] => [at(t, T.calls), avgContext(t.t), at(t, T.read), at(t, T.output), t.cost, pctOf(t.cost, grand.cost)];
    const body: Cell[][] = [];
    const dim = new Set<number>();
    for (const [key, t] of groups) {
        body.push([dimension === 'agents' ? agentLabel(L, key) : key, ...nums(t)]);
        // a machine read by more than one account: each account's part under it, its share that of the machine, as the page
        const accounts = dimension === 'machines' && !flat ? byAccount(rows, key) : [];
        if (accounts.length > 1)
            for (const [account, at] of accounts) {
                dim.add(body.length);
                body.push(['  └ ' + account, ...nums(at).slice(0, -1), pctOf(at.cost, t.cost)]);
            }
    }
    return {
        cols: [col(name, 'text'), col(c.calls, 'int'), col(c.avgContext, 'tok'), col(c.cacheRead, 'tok'), col(c.output, 'tok'), col(c.cost, 'usd'), col(c.share, 'pct')],
        rows: body,
        foot: [c.total, ...nums(grand)],
        dim,
    };
}

// accounts --by-machine: a row per machine and account
export function byMachineReport(L: Dict, rows: PricedRow[], limit?: number) {
    const c = L.col;
    const grand = totals(rows);
    const all = byCost(groupBy(rows, (r) => `${r.machine}\0${r.accountName}`)).map(([key, t]) => [...key.split('\0'), t] as [string, string, Totals]);
    const groups = limit ? all.slice(0, limit) : all;
    const nums = (t: Totals): Cell[] => [at(t, T.calls), avgContext(t.t), at(t, T.read), at(t, T.output), t.cost, pctOf(t.cost, grand.cost)];
    const report: Report = {
        cols: [col(c.machine, 'text'), col(c.account, 'text'), col(c.calls, 'int'), col(c.avgContext, 'tok'), col(c.cacheRead, 'tok'), col(c.output, 'tok'),
            col(c.cost, 'usd'), col(c.share, 'pct')],
        rows: groups.map(([m, a, t]) => [m, a, ...nums(t)]),
        foot: [c.total, '', ...nums(grand)],
    };
    const json = { accounts: groups.map(([machine, account, t]) => ({ machine, account, ...toJson(t) })), totals: toJson(grand) };
    return { report, json };
}

export function dimensionJson(L: Dict, rows: PricedRow[], dimension: Dimension, limit?: number) {
    return {
        [dimension]: dimensionGroups(L, rows, dimension, limit).map(([key, t]) => ({
            [singular[dimension]]: key,
            ...(dimension === 'sessions' && { ...sessionInfo(rows, key), ...span(t) }),
            ...toJson(t),
            ...(dimension === 'machines' && { accounts: byAccount(rows, key).map(([account, at]) => ({ account, ...toJson(at) })) }),
        })),
        totals: toJson(totals(rows)),
    };
}

// ---------- summary

export function summary(L: Dict, paint: Painter, rows: PricedRow[]): string {
    const c = L.col, grand = totals(rows), key = dimensionKey(L);
    const costTable = (title: string, groups: [string, Totals][]): Report => ({
        cols: [col(title, 'text'), col(c.cost, 'usd'), col(c.share, 'pct')],
        rows: groups.map(([k, t]) => [k, t.cost, pctOf(t.cost, grand.cost)]),
    });
    const items: [string, number][] = [
        [L.item.read, grand.c[2]], [L.item.write, grand.c[1]], [L.item.output, grand.c[3]], [L.item.input, grand.c[0]], [L.item.web, grand.c[4]],
    ];
    return [
        paint('bold', fill(L.total, { cost: usd(grand.cost), calls: int(at(grand, T.calls)), machines: grand.machines.size })),
        renderTable(paint, { cols: [col(c.month, 'text'), col(c.cost, 'usd')], rows: byKey(groupBy(rows, periodKey.monthly)).map(([k, t]) => [k, t.cost]) }),
        // one account says nothing; several are the first thing to tell apart
        ...(new Set(rows.map((r) => r.account)).size > 1 ? [renderTable(paint, costTable(c.account, byCost(groupBy(rows, key.accounts))))] : []),
        renderTable(paint, costTable(c.machine, byCost(groupBy(rows, key.machines)))),
        renderTable(paint, costTable(c.model, byCost(groupBy(rows, modelLabel)))),
        renderTable(paint, costTable(c.project, byCost(groupBy(rows, key.projects)).slice(0, 5))),
        renderTable(paint, {
            cols: [col(c.item, 'text'), col(c.cost, 'usd'), col(c.share, 'pct')],
            rows: items.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v, pctOf(v, grand.cost)]),
        }),
    ].join('\n\n');
}

export function summaryJson(L: Dict, rows: PricedRow[]) {
    return {
        totals: toJson(totals(rows)),
        months: periodJson(rows, 'monthly').monthly,
        machines: dimensionJson(L, rows, 'machines').machines,
        accounts: dimensionJson(L, rows, 'accounts').accounts,
        models: dimensionJson(L, rows, 'models').models,
        projects: dimensionJson(L, rows, 'projects').projects,
    };
}

// ---------- insights

const weekdayName = (L: Dict, w: number) =>
    new Intl.DateTimeFormat(L.locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + w))); // 2026-01-04 is a Sunday

export function insights(L: Dict, paint: Painter, input: InsightInput) {
    const { rows, timezone } = input;
    const f = insightFigures(input);
    const { g, dates, calendar, above200k, buckets, bigSessions, models, whatIf, fast, busiestDay, busiestHour, hits, hitTypes, lastHit } = f;
    const t = g.t;

    const clock = localClock(timezone);
    const localTime = (iso: string) => {
        const k = clock(iso);
        return `${k.d} ${String(k.h).padStart(2, '0')}:${String(k.min).padStart(2, '0')}`;
    };

    const json = {
        cost: round(g.cost),
        calls: at(g, T.calls),
        activeDays: dates.length,
        calendarDays: calendar,
        avgContext: Math.round(avgContext(t)),
        maxContext: at(g, T.maxContext),
        cacheHitRatio: round(cacheHitRatio(t)),
        cacheReadShare: round(pctOf(g.c[2], g.cost) / 100),
        cacheWriteShare: round(pctOf(g.c[1], g.cost) / 100),
        oneHourWriteShare: round(writes(g) ? at(g, T.write1h) / writes(g) : 0),
        contextBuckets: { under50k: buckets[0], from50kTo200k: buckets[1], from200kTo500k: buckets[2], over500k: buckets[3] },
        cacheReadAbove200kEstimate: round(above200k),
        largestContextSessions: bigSessions.map(([id, s]) => ({ session: id, ...sessionInfo(rows, id), calls: at(s, T.calls), avgContext: Math.round(avgContext(s.t)), cacheReadCost: round(s.c[2]), cost: round(s.cost) })),
        agents: f.agents.map(([k, s]) => ({ agent: k, cost: round(s.cost), calls: at(s, T.calls) })),
        skills: f.skills.map(([k, s]) => ({ skill: k, cost: round(s.cost), calls: at(s, T.calls) })),
        mcp: f.mcp.map(([k, s]) => ({ mcp: k, cost: round(s.cost), calls: at(s, T.calls) })),
        effort: f.effort.map(([k, s]) => ({ effort: k, cost: round(s.cost), calls: at(s, T.calls) })),
        models: models.map(([k, s]) => ({ model: k, cost: round(s.cost) })),
        sameTokensOn: whatIf.map((w) => ({ model: w.model, cost: round(w.cost) })),
        fastModeCost: round(fast),
        thinkingShareOfOutput: round(at(g, T.output) ? at(g, T.thinking) / at(g, T.output) : 0),
        busiestWeekday: busiestDay && { weekday: weekdayName(L, busiestDay[0]), cost: round(busiestDay[1]) },
        busiestHour: busiestHour && { hour: busiestHour[0], cost: round(busiestHour[1]) },
        rateLimitHits: { total: hits.length, byType: Object.fromEntries(hitTypes), last: lastHit },
    };

    const I = L.ins, c = L.col;
    const pct = (v: number) => v.toFixed(1) + '%';
    const out: string[] = [];
    const section = (title: string, lines: string[]) => out.push(paint('bold', title) + '\n' + lines.join('\n'));
    const kv = (pairs: [string, string][]) => {
        const w = Math.max(...pairs.map(([k]) => k.length));
        return pairs.map(([k, v]) => '  ' + paint('dim', k.padEnd(w)) + '  ' + v);
    };
    const shareTable = (title: string, groups: [string, Totals][]) =>
        renderTable(paint, { cols: [col(title, 'text'), col(c.calls, 'int'), col(c.cost, 'usd'), col(c.share, 'pct')], rows: groups.map(([k, s]) => [k, at(s, T.calls), s.cost, pctOf(s.cost, g.cost)]) });

    section(I.overview, kv([
        [I.cost, usd(g.cost)],
        [I.calls, `${int(at(g, T.calls))}  (${fill(I.perCall, { cost: at(g, T.calls) ? usd(g.cost / at(g, T.calls)) : '–' })})`],
        [I.activeDays, fill(I.activeOf, { active: dates.length, calendar })],
        [I.avgContext, fill(I.avgContextValue, { avg: tokens(avgContext(t)), max: tokens(at(g, T.maxContext)) })],
    ]));
    section(I.cache, kv([
        [I.hitRatio, fill(I.hitRatioValue, { pct: pct(cacheHitRatio(t) * 100) })],
        [I.readShare, fill(I.ofCost, { pct: pct(pctOf(g.c[2], g.cost)) })],
        [I.writeShare, fill(I.oneHour, { pct: pct(pctOf(g.c[1], g.cost)), tier: pct(pctOf(at(g, T.write1h), writes(g))) })],
    ]));
    const bucketTotal = buckets.reduce((a, b) => a + b, 0);
    if (bucketTotal)
        section(I.contextSize, [
            renderTable(paint, { cols: [col(c.context, 'text'), col(c.calls, 'int'), col(c.share, 'pct')], rows: buckets.map((b, i) => [I.bucket[i]!, b, pctOf(b, bucketTotal)]) }),
            fill(I.above200k, { cost: usd(above200k) }),
            paint('dim', I.contextTip),
        ]);
    if (bigSessions.length)
        section(I.bigSessions, [renderTable(paint, {
            cols: [col(c.session, 'text'), col(c.project, 'text'), col(c.calls, 'int'), col(c.avgContext, 'tok'), col(c.readCost, 'usd'), col(c.cost, 'usd')],
            rows: bigSessions.map(([id, s]) => [id.slice(0, 8), sessionInfo(rows, id).project, at(s, T.calls), avgContext(s.t), s.c[2], s.cost]),
        })]);
    section(I.agents, [shareTable(c.agent, f.agents.map(([k, s]) => [agentLabel(L, k), s]))]);
    const { skills, mcp: mcps, effort: efforts } = f;
    if (skills.length) section(I.skills, [shareTable(c.skill, skills.slice(0, 5))]);
    if (mcps.length) section(I.mcp, [shareTable(c.mcp, mcps.slice(0, 5))]);
    if (efforts.length) section(I.effort, [shareTable(c.effort, efforts)]);
    section(I.models, [
        shareTable(c.model, models),
        ...(whatIf.length > 1 ? whatIf.map((w) => fill(I.whatIf, { model: w.model, cost: usd(w.cost) })) : []),
        ...kv([
            ...(fast ? [[I.fast, `${usd(fast)} (${pct(pctOf(fast, g.cost))})`] as [string, string]] : []),
            [I.thinking, fill(I.thinkingValue, { pct: pct(pctOf(at(g, T.thinking), at(g, T.output))) })],
        ]),
    ]);
    const when: [string, string][] = [];
    if (busiestDay) when.push([I.weekday, `${weekdayName(L, busiestDay[0])} (${usd(busiestDay[1])})`]);
    if (busiestHour) when.push([I.hour, `${String(busiestHour[0]).padStart(2, '0')}:00–${String((busiestHour[0] + 1) % 24).padStart(2, '0')}:00 (${usd(busiestHour[1])})`]);
    if (when.length) section(I.when, kv(when));
    section(I.limits, ['  ' + (hits.length
        ? fill(I.limitsValue, { n: hits.length, types: [...hitTypes].map(([k, v]) => `${limitName(L, k)}: ${v}`).join(', '), last: localTime(lastHit!) })
        : I.noLimits)]);

    return { text: out.join('\n\n'), json };
}

// ---------- plan

export function planReport(L: Dict, paint: Painter, rows: PricedRow[], limits: MachineLimit[], opts: { timezone: string; plan?: string; accounts: Map<string, Account> }) {
    const c = L.col, P = L.plan;
    const fig = planFigures(rows, limits, opts);
    const { plans, onTeam, accounts: perAccount } = fig;
    const line = (label: string, l: PlanLine): Cell[] => [label, l.days, l.cost, l.perMonth, ...l.multiples, l.hits];
    const months = fig.months.map((m) => line(m.month, m));
    const foot = line(c.total, fig.total);
    const report: Report = {
        cols: [col(c.month, 'text'), col(c.days, 'int'), col(c.cost, 'usd'), col(c.perMonth, 'usd'),
            ...plans.map(([k, price]) => col(`${PLAN_NAMES[k]!} ($${price})${isBetaPlan(k) ? ' ' + BETA : ''}`, 'x')), col(c.limitHits, 'int')],
        rows: months,
        foot,
    };
    const perMonth = foot[3] as number;
    const { accounts: paid, price: paidPrice, per30: paidPer30 } = fig.paid;
    // a plan key from another version, or one typed by hand, shows as it is
    const planLabel = (plan?: string) =>
        plan === 'free' ? P.sponsored : plan ? (Object.hasOwn(PLAN_NAMES, plan) ? PLAN_NAMES[plan]! : plan) + (isBetaPlan(plan) ? ' ' + BETA : '') : '–';
    const accountsReport: Report = {
        cols: [col(c.account, 'text'), col(c.plan, 'text'), col(c.planPrice, 'usd'), col(c.days, 'int'), col(c.cost, 'usd'), col(c.perMonth, 'usd'),
            col(c.multiple, 'x'), col(c.limitHits, 'int')],
        rows: perAccount.map((a) => [a.name, planLabel(a.plan), a.price ?? '–', a.days, a.cost, a.per30, a.multiple ?? '–', a.hits]),
        foot: [c.total, '', paidPrice, fig.total.days, fig.total.cost, perMonth, fig.paid.multiple ?? '–', fig.total.hits],
    };

    const unpriced = perAccount.filter((a) => a.price === undefined);
    const sponsored = perAccount.filter((a) => a.price === 0);
    const notes = [
        paid.length === 1
            ? markBeta(paint, fill(P.yours, { plan: planLabel(paid[0]!.plan), price: paid[0]!.price!, multiple: paid[0]!.multiple!.toFixed(1) }))
            : paid.length
              ? fill(P.combined, { n: paid.length, price: paidPrice, multiple: fig.paid.multiple!.toFixed(1) })
              : P.noPlan,
        ...(sponsored.length ? [fill(P.sponsoredNote, { names: sponsored.map((a) => a.name).join(', ') })] : []),
        ...(unpriced.length && paid.length ? [fill(P.unpricedNote, { names: unpriced.map((a) => a.name).join(', ') })] : []),
        ...(onTeam ? [`${beta(paint)} ${P.betaTeam}`] : []),
        paint('dim', P.note),
    ];
    const json = {
        months: months.map((r) => ({ month: r[0], days: r[1], cost: round(r[2] as number), per30Days: round(r[3] as number), limitHits: r[r.length - 1] })),
        total: { days: fig.total.days, cost: round(fig.total.cost), per30Days: round(perMonth), limitHits: fig.total.hits },
        multiples: Object.fromEntries(plans.map(([k, p]) => [k, round(perMonth / p)])),
        plan: opts.plan ?? null,
        accounts: perAccount.map((a) => ({
            account: a.name, plan: a.plan ?? null, price: a.price ?? null, days: a.days, cost: round(a.cost), per30Days: round(a.per30),
            multiple: a.multiple === undefined ? null : round(a.multiple), limitHits: a.hits,
        })),
        paid: { price: paidPrice, per30Days: round(paidPer30), multiple: fig.paid.multiple === undefined ? null : round(fig.paid.multiple) },
    };
    return { report, accountsReport, notes, json };
}

// ---------- 5-hour blocks

// `hours`, `limits`: every one of them, which the windows are found from; `shown`: those the filters keep (default all)
export function blocksReport(
    L: Dict, hours: PricedHour[], limits: MachineLimit[], opts: { timezone: string; limit?: number; now?: Date; shown?: { hours: PricedHour[]; limits: MachineLimit[] } },
): Report {
    const c = L.col;
    const blocks = blocksOf(hours, limits, opts.timezone, opts.shown);
    const several = new Set(blocks.map((b) => b.account)).size > 1;
    const nowAt = (opts.now ?? new Date()).getTime() / 6e4, clock = localClock(opts.timezone);
    const shown = opts.limit ? blocks.slice(-opts.limit) : blocks;
    const sum = (k: 'calls' | 'tokens' | 'cost' | 'hits') => shown.reduce((a, b) => a + b[k], 0);
    return {
        cols: [...(several ? [col(c.account, 'text')] : []), col(c.start, 'text'), col(c.end, 'text'), col(c.calls, 'int'), col(c.tokens, 'tok'),
            col(c.cost, 'usd'), col(c.limitHits, 'int'), col(c.state, 'text')],
        rows: shown.map((b) => {
            const left = hoursLeft(b, nowAt);
            const minutes = Math.round((left ?? 0) * 60);
            const state = left === undefined ? '' : fill(L.blocks.active, { left: `${Math.floor(minutes / 60)}h ${minutes % 60}m` });
            return [...(several ? [b.name] : []), minuteLabel(clock, b.start), minuteLabel(clock, b.end), b.calls, b.tokens, b.cost, b.hits, state];
        }),
        foot: [...(several ? [c.total, ''] : [c.total]), '', sum('calls'), sum('tokens'), sum('cost'), sum('hits'), ''],
    };
}
