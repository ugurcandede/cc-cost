import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { E, json, near, oracle, report, resetsOracle, same, type Oracle } from './world.ts';

// Every terminal report on the oracle's data against test/fixtures/oracle/expected.json, which was worked out without
// cc-cost's code (expected.md says how). The reports run in process, at the oracle's now, from the data folder the two
// machines' syncs wrote, without syncing again. Money and ratios in --json are written at 4 places, so they are equal
// when the oracle's value rounds to cc-cost's; counts are equal exactly.

let o: Oracle;
before(async () => {
    o = await oracle();
});
const from = () => o.laptop; // the machine that synced last; either reads every machine

// cc-cost's toJson() of a group against the oracle's totals of the same calls
function sameTotals(j: any, e: any, what: string) {
    near(j.cost, e.cost, `${what} cost`);
    same(j.calls, e.calls, `${what} calls`);
    same(j.inputTokens, e.input, `${what} input`);
    same(j.cacheWrite5mTokens, e.write5m, `${what} write 5m`);
    same(j.cacheWrite1hTokens, e.write1h, `${what} write 1h`);
    same(j.cacheReadTokens, e.read, `${what} read`);
    same(j.outputTokens, e.output, `${what} output`);
    same(j.thinkingTokens, e.thinking, `${what} thinking`);
    same(j.webSearches, e.webSearch, `${what} web searches`);
    same(j.maxContext, e.maxContext, `${what} max context`);
    if (e.avgContext !== undefined) same(j.avgContext, Math.round(e.avgContext), `${what} avg context`);
    for (const k of ['input', 'cacheWrite', 'cacheRead', 'output', 'webSearch']) near(j.costBreakdown[k], e.costs[k], `${what} ${k} cost`);
}

// A list of groups, in cc-cost's order, against the oracle's list in its order
function sameRows(rows: any[], expected: any[], key: string, ekey: string, what: string, check = sameTotals) {
    assert.deepEqual(rows.map((r) => r[key]), expected.map((r) => r[ekey]), `${what}: the rows and their order`);
    rows.forEach((r, i) => check(r, expected[i], `${what} ${r[key]}`));
}

// skills and mcp: cc-cost adds a "(none)" row for the calls attributed to none; it holds what the named rows leave
function withNone(expected: any[], all: any, key: string) {
    const named = expected.reduce((a: number, r: any) => a + r.cost, 0);
    const calls = all.calls - expected.reduce((a: number, r: any) => a + r.calls, 0);
    return [...expected, { [key]: en.dash.none, cost: all.cost - named, calls }].sort((a, b) => b.cost - a.cost);
}

test('the sync lines: transcripts read, duplicate lines skipped', () => {
    for (const m of ['desk', 'laptop'] as const) {
        const s = E.scanned[m];
        assert.ok(o.synced[m].includes(fill(en.scanned, { machine: m, files: s.files, dupes: s.duplicates })), `${m}: ${o.synced[m]}`);
    }
});

test('the summary (cc-cost --json)', async () => {
    const j = await json(from(), []);
    sameTotals(j.totals, { ...E.cli.totals, avgContext: E.cli.insights.avgContext }, 'total');
    sameRows(j.months, E.cli.monthly, 'period', 'key', 'months');
    sameRows(j.machines, E.cli.machines, 'machine', 'machine', 'machines');
    sameRows(j.accounts, E.cli.accounts, 'account', 'account', 'accounts');
    sameRows(j.models, E.cli.models, 'model', 'model', 'models');
    sameRows(j.projects, E.cli.projects, 'project', 'project', 'projects');
});

test('the summary text: the total line', async () => {
    const { out } = await report(from(), []);
    const t = E.cli.totals;
    assert.ok(out.includes(fill(en.total, { cost: '$' + t.cost.toFixed(2), calls: t.calls, machines: 2 })), out);
});

test('daily, weekly, monthly', async () => {
    for (const p of ['daily', 'weekly', 'monthly']) {
        const j = await json(from(), [p]);
        sameRows(j[p], E.cli[p], 'period', 'key', p);
        sameTotals(j.totals, E.cli.totals, `${p} total`);
    }
});

test('daily --breakdown: each day per model', async () => {
    const j = await json(from(), ['daily', '--breakdown']);
    const rows = j.daily.flatMap((d: any) => d.models.map((m: any) => ({ ...m, key: `${d.period} ${m.model}` })));
    const expected = E.cli.daily.flatMap((d: any) =>
        E.cli.dailyBreakdown.filter((b: any) => b.date === d.key).sort((a: any, b: any) => b.cost - a.cost).map((b: any) => ({ ...b, key: `${b.date} ${b.model}` })));
    sameRows(rows, expected, 'key', 'key', 'breakdown');
});

test('models, machines (with their accounts), accounts, projects, agents', async () => {
    sameRows((await json(from(), ['models'])).models, E.cli.models, 'model', 'model', 'models');
    const machines = (await json(from(), ['machines'])).machines;
    sameRows(machines, E.cli.machines, 'machine', 'machine', 'machines');
    machines.forEach((m: any, i: number) => sameRows(m.accounts, E.cli.machines[i].accounts, 'account', 'account', `${m.machine}'s accounts`));
    sameRows((await json(from(), ['accounts'])).accounts, E.cli.accounts, 'account', 'account', 'accounts');
    sameRows((await json(from(), ['projects'])).projects, E.cli.projects, 'project', 'project', 'projects');
    sameRows((await json(from(), ['agents'])).agents, E.cli.agents, 'agent', 'agent', 'agents');
});

test('accounts --by-machine', async () => {
    const j = await json(from(), ['accounts', '--by-machine']);
    const key = (r: any) => `${r.machine} ${r.account}`;
    sameRows(j.accounts.map((r: any) => ({ ...r, key: key(r) })), E.cli.accountsByMachine.map((r: any) => ({ ...r, key: key(r) })), 'key', 'key', 'by machine');
});

test('skills and mcp', async () => {
    const all = E.cli.totals;
    const check = (j: any, e: any, what: string) => {
        near(j.cost, e.cost, `${what} cost`);
        same(j.calls, e.calls, `${what} calls`);
    };
    sameRows((await json(from(), ['skills'])).skills, withNone(E.cli.skills, all, 'skill'), 'skill', 'skill', 'skills', check);
    sameRows((await json(from(), ['mcp'])).mcp, withNone(E.cli.mcp, all, 'mcp'), 'mcp', 'mcp', 'mcp', check);
});

test('sessions: cost, calls, project, machine, first and last call', async () => {
    const j = await json(from(), ['sessions']);
    sameRows(j.sessions, E.cli.sessions, 'session', 'session', 'sessions', (r, e, what) => {
        sameTotals(r, e, what);
        same(r.project, e.project, `${what} project`);
        same(r.machine, E.calls.find((c: any) => c.session === e.session).machine, `${what} machine`);
        // the terminal gives a session's first and last day (local), the page its times
        const day = (iso: string) => E.calls.find((c: any) => c.ts === iso).date;
        same(r.first, day(e.first), `${what} first`);
        same(r.last, day(e.last), `${what} last`);
    });
});

test('insights --json', async () => {
    const j = await json(from(), ['insights']);
    const e = E.cli.insights;
    near(j.cost, e.cost, 'cost');
    same(j.calls, e.calls, 'calls');
    same(j.activeDays, e.activeDays, 'active days');
    same(j.calendarDays, e.calendarDays, 'calendar days');
    same(j.avgContext, Math.round(e.avgContext), 'average context');
    same(j.maxContext, e.maxContext, 'largest context');
    near(j.cacheHitRatio, e.hitRatio, 'cache hit ratio');
    near(j.cacheReadShare, e.readCostShare, 'cache reads, share of cost');
    near(j.cacheWriteShare, e.writeCostShare, 'cache writes, share of cost');
    near(j.oneHourWriteShare, e.oneHourShareOfWriteTokens, '1-hour tier, share of the cache write tokens');
    assert.deepEqual(Object.values(j.contextBuckets), e.buckets.map((b: any) => b.calls), 'calls by context size');
    for (const [k, list] of [['agent', 'agents'], ['skill', 'skills'], ['mcp', 'mcp']] as const)
        sameRows(j[list], E.cli[list], k, k, `insights ${list}`, (r, x, what) => {
            near(r.cost, x.cost, `${what} cost`);
            same(r.calls, x.calls, `${what} calls`);
        });
    sameRows(j.models, E.cli.models, 'model', 'model', 'insights models', (r, x, what) => near(r.cost, x.cost, what));
    assert.ok(j.sameTokensOn.length > 0, 'the same tokens on other models');
    for (const w of j.sameTokensOn) {
        assert.ok(w.model in e.whatIf, `the same tokens on ${w.model}: the oracle has no value`);
        near(w.cost, e.whatIf[w.model], `the same tokens on ${w.model}`);
    }
    near(j.fastModeCost, e.fast.cost, 'fast mode cost');
    near(j.thinkingShareOfOutput, e.thinkingShare, 'thinking share');
    const weekdays: Record<string, string> = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
    same(j.busiestWeekday.weekday, weekdays[e.busiestWeekday], 'busiest weekday');
    near(j.busiestWeekday.cost, e.busiestWeekdayCost, 'busiest weekday cost');
    same(j.busiestHour.hour, e.busiestHour, 'busiest hour');
    near(j.busiestHour.cost, e.busiestHourCost, 'busiest hour cost');
    same(j.rateLimitHits.total, e.limits.hits, 'limit hits');
    assert.deepEqual(Object.keys(j.rateLimitHits.byType).sort(), [...e.limits.types].sort(), 'limit hit types');
    same(Date.parse(j.rateLimitHits.last), Date.parse(e.limits.last), 'last limit hit');
});

test('insights text: overview and cache lines', async () => {
    const { out } = await report(from(), ['insights']);
    const e = E.cli.insights;
    for (const line of [
        fill(en.ins.activeOf, { active: e.activeDays, calendar: e.calendarDays }),
        fill(en.ins.hitRatioValue, { pct: (e.hitRatio * 100).toFixed(1) + '%' }),
        fill(en.ins.ofCost, { pct: (e.readCostShare * 100).toFixed(1) + '%' }),
        fill(en.ins.thinkingValue, { pct: (e.thinkingShare * 100).toFixed(1) + '%' }),
    ]) assert.ok(out.includes(line), `insights lacks "${line}"`);
});

test('plan --json: months, the total, each account, the paid plans together', async () => {
    const j = await json(from(), ['plan']);
    const e = E.cli.plan;
    sameRows(j.months, e.months, 'month', 'month', 'plan months', (r, x, what) => {
        same(r.days, x.days, `${what} days`);
        near(r.cost, x.cost, `${what} cost`);
        near(r.per30Days, x.per30, `${what} per 30 days`);
        same(r.limitHits, x.hits, `${what} limit hits`);
    });
    same(j.total.days, e.total.days, 'total days');
    near(j.total.cost, e.total.cost, 'total cost');
    near(j.total.per30Days, e.total.per30, 'total per 30 days');
    same(j.total.limitHits, e.total.hits, 'total limit hits');
    assert.ok(Object.keys(j.multiples).length > 0, 'the multiples of the plans');
    for (const [plan, x] of Object.entries(j.multiples)) near(x, e.total.multiples[plan], `× ${plan}`);
    sameRows(j.accounts, e.accounts, 'account', 'account', 'plan accounts', (r, x, what) => {
        same(r.plan, x.plan, `${what} plan`);
        same(r.price, x.price, `${what} price`);
        same(r.days, x.days, `${what} days`);
        near(r.cost, x.cost, `${what} cost`);
        near(r.per30Days, x.per30, `${what} per 30 days`);
        if (x.multiple === null) same(r.multiple, null, `${what} multiple`);
        else near(r.multiple, x.multiple, `${what} multiple`);
        same(r.limitHits, x.hits, `${what} limit hits`);
    });
    same(j.paid.price, e.combined.price, 'paid plans together');
    near(j.paid.per30Days, e.combined.per30, 'paid accounts per 30 days');
    near(j.paid.multiple, e.combined.multiple, 'paid plans multiple');
});

test('plan text: the paid plans line, the sponsored seat, the Team note', async () => {
    const { out } = await report(from(), ['plan']);
    const c = E.cli.plan.combined;
    for (const line of [
        fill(en.plan.combined, { n: c.n, price: c.price, multiple: c.multiple.toFixed(1) }),
        fill(en.plan.sponsoredNote, { names: E.cli.plan.sponsored.join(', ') }),
        en.plan.betaTeam,
    ]) assert.ok(out.includes(line), `plan lacks "${line}"`);
});

// A window as `blocks --json` writes it, against the oracle's
function sameBlock(r: any, e: any, what: string, several: boolean) {
    const C = en.col;
    if (several) same(r[C.account], e.account, `${what} account`);
    same(r.start, e.start, `${what} start`);
    same(r.end, e.end, `${what} end`);
    // whole calls and tokens: a shared hour's are split by the largest remainder (expected.md §10)
    same(r[C.calls], e.calls, `${what} calls`);
    same(r[C.tokens], e.tokens, `${what} tokens`);
    near(r[C.cost], e.cost, `${what} cost`);
    same(r[C.limitHits], e.hits, `${what} limit hits`);
    same(r[C.state], e.active ? fill(en.blocks.active, { left: `${Math.floor(e.minutesLeft / 60)}h ${e.minutesLeft % 60}m` }) : '', `${what} state`);
}

test('blocks --json: every window of every account', async () => {
    const j = await json(from(), ['blocks']);
    assert.deepEqual(j.map((r: any) => `${r[en.col.account]} ${r.start}`), E.cli.blocks.map((b: any) => `${b.account} ${b.start}`), 'the windows');
    j.forEach((r: any, i: number) => sameBlock(r, E.cli.blocks[i], `window ${r.start}`, true));
});

test('blocks --account Personal: its windows only, the limit hit fixing the last', async () => {
    const j = await json(from(), ['blocks', '--account', 'Personal']);
    assert.deepEqual(j.map((r: any) => r.start), E.filters.blocksPersonal.map((b: any) => b.start), 'the windows');
    j.forEach((r: any, i: number) => sameBlock(r, E.filters.blocksPersonal[i], `window ${r.start}`, false));
});

test('blocks text: the open windows with the time left', async () => {
    const { out } = await report(from(), ['blocks']);
    for (const b of E.cli.blocks.filter((x: any) => x.active))
        assert.ok(out.includes(fill(en.blocks.active, { left: `${Math.floor(b.minutesLeft / 60)}h ${b.minutesLeft % 60}m` })), `${b.account}'s open window`);
});

test('pricing --json: the rates in use are the pricing page\'s', async () => {
    const p = await json(from(), ['pricing']);
    for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) assert.deepEqual(p.models[m], E.pricing[m], m);
    assert.deepEqual(p.fast['claude-opus-5-5'], E.pricing['claude-opus-5-5-fast'], 'Opus 5.5 fast');
    assert.deepEqual(p.tiers['claude-haiku-5-5'].find((t: any) => t.above === 100000)?.price, E.pricing['claude-haiku-5-5 over 100000'], 'Haiku 5.5 over 100,000');
    same(p.webSearch, E.pricing.webSearchPerThousand / 1000, 'a web search');
});

// The same reports through the filters (docs/cli.md "Filters")
const FILTERS: [string, string[]][] = [
    ['accountWork', ['--account', 'Work']],
    ['machineLaptop', ['--machine', 'laptop']],
    ['sinceNov', ['--since', '2026-11-01']],
    ['last7', ['--last', '7']],
    ['modelOpus', ['--model', 'opus']],
];
for (const [name, args] of FILTERS)
    test(`filters ${args.join(' ')}: daily, models, projects, accounts, sessions`, async () => {
        const e = E.filters[name];
        const daily = await json(from(), ['daily', ...args]);
        sameRows(daily.daily, e.daily, 'period', 'key', 'daily');
        sameTotals(daily.totals, e.totals, 'total');
        sameRows((await json(from(), ['models', ...args])).models, e.models, 'model', 'model', 'models');
        sameRows((await json(from(), ['projects', ...args])).projects, e.projects, 'project', 'project', 'projects');
        sameRows((await json(from(), ['accounts', ...args])).accounts, e.accounts, 'account', 'account', 'accounts');
        sameRows((await json(from(), ['sessions', ...args])).sessions, e.sessions, 'session', 'session', 'sessions');
    });

test('the Turkish terminal: the daily table\'s total row', async () => {
    const { out } = await report(from(), ['daily', '--lang', 'tr']);
    const { tr } = await import('../../src/i18n/tr.ts');
    assert.ok(out.includes(tr.col.total) && out.includes('$' + E.cli.totals.cost.toFixed(2)), out);
});

// ---------- the second, small fixture: limit resets and an unevenly shared hour (expected.md §10)

test('limit resets: a window from a reset with no calls, a window cut by a reset, a shared hour in whole calls', async () => {
    const { run } = await resetsOracle();
    const j = JSON.parse(await run(['blocks', '--json']));
    assert.deepEqual(j.map((r: any) => `${r.start} – ${r.end}`), E.resets.blocks.map((b: any) => `${b.start} – ${b.end}`), 'the windows');
    j.forEach((r: any, i: number) => sameBlock(r, E.resets.blocks[i], `window ${r.start}`, false));
    const text = await run(['blocks']);
    const open = E.resets.rightNow[0];
    assert.ok(text.includes(fill(en.blocks.active, { left: open.left })), text);
});

test('one limit hit recorded by two machines counts once: blocks, plan, insights', async () => {
    const { run } = await resetsOracle();
    const e = E.resets;
    const blocks = JSON.parse(await run(['blocks', '--json']));
    same(blocks.reduce((a: number, b: any) => a + b[en.col.limitHits], 0), e.blocks.reduce((a: number, b: any) => a + b.hits, 0), 'hits in the windows');
    const plan = JSON.parse(await run(['plan', '--json']));
    same(plan.total.limitHits, e.plan.total.hits, 'plan: limit hits');
    assert.deepEqual(plan.months.map((m: any) => [m.month, m.limitHits]), e.plan.months.map((m: any) => [m.month, m.hits]), 'plan: hits per month');
    assert.deepEqual(plan.accounts.map((a: any) => [a.account, a.limitHits]), e.plan.accounts.map((a: any) => [a.account, a.hits]), 'plan: hits per account');
    const ins = JSON.parse(await run(['insights', '--json']));
    same(ins.rateLimitHits.total, e.hits.length, 'insights: limit hits');
    same(ins.rateLimitHits.byType.five_hour, e.hits.length, 'insights: 5-hour limit hits');
});
