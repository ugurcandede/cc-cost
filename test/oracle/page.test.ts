import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CALL } from '../../src/core/container.ts';
import { loadData, type Loaded, type LoadWindow } from '../../src/dashboard/load.ts';
import { en } from '../../src/i18n/en.ts';
import { tr } from '../../src/i18n/tr.ts';
import { dom, tick } from '../dashboard/fixture.ts';
import { fill, hm, int, pct, plural, times, tokens, usd } from './show.ts';
import { E, IDS, NOW, oracle, resetsOracle, RESETS_NOW, TZ } from './world.ts';

// Every figure of the page on the oracle's data against test/fixtures/oracle/expected.json. The data folder is the one
// the two machines' syncs wrote; the page's own loader reads it, each file run as a script as the browser does; App is
// mounted under happy-dom at the oracle's now and time zone, for several periods, one account and one model filter.
// A figure is compared as the page writes it: the oracle's number in the page's format (2 places for money, 1 for
// percent and multiples, K and M for tokens); expected.json avoids half cents.

const T = en.dash;
const monthNames: Record<string, string> = { '2026-10': 'October', '2026-11': 'November' };
const shortDay = (d: string) => new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
const longDay = (d: string) => new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// The data folder as the page reads it from file://: every file a script calling ccCost
async function load(data: string): Promise<Loaded> {
    let current: string | null = null;
    const win: LoadWindow = { URL, document: { get currentScript() {
        return current === null ? null : { getAttribute: (name: string) => (name === 'src' ? current : null) };
    } } };
    const addScript = async (src: string) => {
        const file = fileURLToPath(src);
        if (!fs.existsSync(file)) throw new Error('404');
        current = src;
        try {
            new Function(CALL, fs.readFileSync(file, 'utf8'))(win.ccCost);
        } finally {
            current = null;
        }
    };
    return loadData({ base: pathToFileURL(path.join(data, 'dashboard.html')).href, http: false, now: NOW, win, addScript });
}

let loaded: Loaded;
before(async () => {
    loaded = await load((await oracle()).data);
    assert.deepEqual(loaded.problems, [], 'every file of the data folder loads');
});

const d = dom();
beforeEach(d.open);
afterEach(d.close);
// The page on a screen, with a view as the browser would have saved it
const show = async (route: string, initial: object = {}, lang = 'en') => {
    d.page({ loaded, now: NOW, timezone: TZ, route: route as never, lang: lang as never, initial: { period: '30d', ...initial }, width: 640, room: 1280 });
    await tick();
};
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const rows = (q: string) => d.$$(q).map((tr) => [...tr.children].map((c) => text(c)));

// ---------- the overview, per period

const PERIODS = ['30d', 'month', 'all', '7d', 'today'] as const;
const views: [string, object, any][] = [
    ...PERIODS.map((p): [string, object, any] => [p, { period: p }, E.page.periods[p]]),
    ['Work, 30 days', { filters: { account: IDS.Work } }, E.page.work30d],
    ['opus, 30 days', { filters: { model: ['claude-opus-5-5', 'claude-opus-5-5-fast'] } }, E.page.opus30d],
];

function stat(label: string) {
    const box = d.$$('.stats > div').find((x) => text(x.querySelector('.muted')) === label);
    assert.ok(box, `the "${label}" figure is shown`);
    return { value: text(box.querySelector('.stat')), notes: [...box.querySelectorAll('.small')].map(text) };
}

for (const [name, view, e] of views)
    describe(`overview, ${name}`, () => {
        test('the receipt: total, where the money goes, the cache saving, what you pay, the multiple', async () => {
            await show('overview', view);
            assert.equal(text(d.$('.receipt .total')), usd(e.total), 'API equivalent');
            const labels: Record<string, string> = { [T.cacheRead]: 'read', [T.cacheWrite]: 'write', [T.output]: 'output', [T.input]: 'input', [T.web]: 'web' };
            const items = d.$$('.receipt .item-line').map((x) => [...x.children].map(text).filter(Boolean));
            const shown = Object.entries(e.cache).filter(([, v]: [string, any]) => v.cost > 0);
            assert.equal(items.length, shown.length, 'one line per kind of cost');
            for (const [label, cost, share] of items) {
                const k = labels[label!]!;
                assert.deepEqual([cost, share], [usd(e.cache[k].cost), pct(e.cache[k].share)], label);
            }
            assert.equal(text(d.$('.receipt .saved')), fill(T.ov.saved, { cost: usd(e.saved) }), 'without the cache');
            assert.equal(text(d.$('.receipt .paid .mono')), usd(e.paid.price), 'you pay');
            assert.equal(text(d.$('.receipt .worth .multiple')), times(e.paid.multiple), 'plan multiple');
        });

        test('the pace: daily average, per workday, active days, month-end estimate, against the days before, calls', async () => {
            await show('overview', view);
            const perDay = stat(T.ov.perDay);
            assert.equal(perDay.value, usd(e.dailyAvg), 'daily average');
            assert.ok(perDay.notes.includes(fill(T.ov.perWorkday, { cost: usd(e.perWorkday) })), `per workday: ${perDay.notes}`);
            assert.ok(perDay.notes.includes(fill(en.ins.activeOf, { active: e.activeDays, calendar: e.calendar })), `active days: ${perDay.notes}`);
            assert.equal(stat(T.ov.projected).value, usd(e.monthEnd), 'month-end estimate');
            const against = name === 'all' ? stat(T.ov.againstAll) : stat(plural(T.ov.against, e.span));
            const change = e.change === null ? '–' : `${e.change > 0 ? '+' : ''}${Math.round(e.change * 100)}%`;
            assert.equal(against.value, change, 'against the days before');
            assert.deepEqual(against.notes, [e.prevCost === null ? T.ov.noCompare : fill(T.ov.before, { cost: usd(e.prevCost) })]);
            const calls = stat(T.ov.calls);
            assert.equal(calls.value, int(e.calls), 'calls');
            assert.deepEqual(calls.notes, [fill(en.ins.perCall, { cost: usd(e.perCall) })], 'cost per call');
        });

        test('the daily chart: one bar per day, its cost; the legend by model and by account', async () => {
            await show('overview', view);
            const days = d.$$('.daily g.day');
            const bars = e.chart;
            assert.equal(days.length, bars.length, 'bars');
            days.forEach((g, i) => assert.ok(Math.abs(Number(g.getAttribute('data-cost')) - bars[i].cost) < 1e-9, `${bars[i].date}: ${g.getAttribute('data-cost')} vs ${bars[i].cost}`));
            for (const split of ['model', 'account'] as const) {
                await show('overview', { ...view, split });
                const want = new Map<string, number>();
                for (const day of e.chart) for (const [k, v] of Object.entries(day[split])) want.set(k, (want.get(k) ?? 0) + (v as number));
                const legend = d.$$('.legend > *').map((x) => [...x.children].map(text).filter(Boolean));
                assert.deepEqual(new Map(legend.map(([n, c]) => [n, c])), new Map([...want].map(([k, v]) => [k, usd(v)])), `legend by ${split}`);
            }
        });

        test('the models and projects tables', async () => {
            await show('overview', view);
            const [models, projects] = d.$$('.tables section.card').map((c) => [...c.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map(text)));
            const want = (list: any[], key: string) => list.slice(0, 4).map((r) => [r[key], usd(r.cost), pct(r.share), tokens(r.avgContext)]);
            assert.deepEqual(models, want(e.models, 'model'), 'models');
            assert.deepEqual(projects, want(e.projects, 'project'), 'projects');
        });
    });

test('right now: today\'s cost, each open 5-hour block with its time left and cost', async () => {
    await show('overview');
    assert.equal(text(d.$('.now strong')), usd(E.page.periods.today.total), 'today');
    const blocks = d.$$('.now .block').map((b) => [...b.children].map((c) => text(c)));
    assert.deepEqual(blocks, E.page.rightNow.map((b: any) =>
        [fill(T.ov.block, { name: b.account }), fill(T.ov.blockLeft, { left: hm(b.minutesLeft), cost: usd(b.cost) })]));
});

test('what stands out: the limit hits', async () => {
    await show('overview');
    const e = E.page.periods['30d'];
    const last = e.hits.at(-1);
    const titles = d.$$('.highlights .hl-title').map(text);
    assert.ok(titles.includes(plural(T.ov.hitsTitle, e.hits.length)), titles.join(' | '));
    const bodies = d.$$('.highlights .hl-text p:not(.hl-title)').map(text);
    assert.ok(bodies.includes(fill(T.ov.hitsBody, { date: longDay(last.local.slice(0, 10)), time: last.local.slice(11), account: last.account, machine: last.machine })), bodies.join(' | '));
});

test('the Turkish page: the overview\'s labels and the same figures', async () => {
    await show('overview', {}, 'tr');
    const e = E.page.periods['30d'];
    assert.equal(text(d.$('.receipt h2')), tr.dash.ov.apiEquivalent);
    assert.equal(text(d.$('.receipt .total')), usd(e.total));
    const box = d.$$('.stats > div').find((x) => text(x.querySelector('.muted')) === tr.dash.ov.perDay);
    assert.ok(box, 'the daily average under its Turkish label');
    assert.equal(text(box.querySelector('.stat')), usd(e.dailyAvg));
});

// ---------- the other screens

for (const [name, view, e] of views.filter(([n]) => ['30d', 'month', 'all', 'Work, 30 days'].includes(n)))
    describe(`screens, ${name}`, () => {
        test('models: cost, share, calls, average context, cache read, output', async () => {
            await show('models', view);
            const got = d.$$('.by-model tbody tr').map((tr) => [text(tr.querySelector('th .cut')), text(tr.querySelector('th .note')), ...[...tr.querySelectorAll('td')].map(text)]);
            assert.deepEqual(got, e.models.map((m: any) => [m.model, m.tierTokens ? fill(T.md.tier, { tokens: tokens(m.tierTokens) }) : '',
                usd(m.cost), pct(m.share), int(m.calls), tokens(m.avgContext), tokens(m.read), tokens(m.output)]));
        });

        test('projects: calls, cost, share, sessions, average context', async () => {
            await show('projects', view);
            assert.deepEqual(rows('.projects .list tbody tr').map((r) => r.slice(0, 6)), e.projects.map((p: any) => [
                p.project, int(p.calls), usd(p.cost), pct(p.share), int(p.sessions), tokens(p.avgContext)]));
        });

        test('sessions: id, start, last active, duration, calls, average context, cost', async () => {
            await show('sessions', view);
            const clock = (iso: string) => {
                const local = E.calls.find((c: any) => c.ts === iso);
                return `${shortDay(local.date)} ${String(local.hour).padStart(2, '0')}:${iso.slice(14, 16)}`;
            };
            const duration = (m: number) => (m < 60 ? fill(en.dash.ss.min, { m }) : hm(m));
            // start, last active and duration are the session's own, from all of its calls, whatever the filters
            const whole = (id: string) => E.calls.filter((c: any) => c.session === id).map((c: any) => c.ts).sort();
            const minutes = (ts: string[]) => Math.round((Date.parse(ts.at(-1)!) - Date.parse(ts[0]!)) / 6e4);
            assert.deepEqual(rows('.sessions .list tbody tr').map((r) => [r[0]!.slice(0, 8), ...r.slice(1, 4), r[4], r[5]!.replace(en.dash.ss.big, ''), r[6]]),
                e.sessions.slice(0, 15).map((s: any) => {
                    const ts = whole(s.session);
                    return [s.id8, clock(ts[0]!), clock(ts.at(-1)!), duration(minutes(ts)), int(s.calls), tokens(s.avgContext), usd(s.cost)];
                }));
        });

        test('agents and tools: main thread and subagents, skills, MCP servers', async () => {
            await show('attribution', view);
            for (const [cls, list, key] of [['agents', e.agents, 'agent'], ['skills', e.skills, 'skill'], ['mcp', e.mcp, 'mcp']] as const) {
                const lines = d.$$(`.${cls} .groups-list li .group-line`).map((l) => [...l.children].map(text));
                assert.deepEqual(lines, list.map((x: any) => [x[key] === 'main' ? T.main : x[key], plural(en.dash.at.calls, x.calls), usd(x.cost), pct(x.share)]), cls);
            }
        });

        test('machines: calls, cost, share, each account\'s part', async () => {
            await show('machines', view);
            const got = d.$$('.machines .list tbody tr').map((tr) => ({
                machine: text(tr.querySelector('th .cut')), splits: [...tr.querySelectorAll('.split')].map(text),
                cells: [...tr.querySelectorAll('td')].slice(2).map(text),
            }));
            assert.deepEqual(got, e.machines.map((m: any) => ({
                machine: m.machine, splits: m.accounts.map((a: any) => `${a.account} ${usd(a.cost)} · ${pct(a.cost / m.cost)}`),
                cells: [int(m.calls), usd(m.cost), pct(m.share)],
            })));
        });

        test('limits: month by month against each plan, the total, the notes', async () => {
            await show('limits', view);
            const months = rows('.months tbody tr');
            const plan = E.cli.plan;
            const lines = e.plan.map((m: any) => [monthNames[m.month], int(m.days), usd(m.cost), usd(m.per30)]);
            assert.deepEqual(months.map((r) => r.slice(0, 4)), lines, 'months');
            months.forEach((r, i) => assert.equal(r.at(-1), int(e.plan[i].hits), `${r[0]} hits`));
            const heads = d.$$('.months thead th').map(text).slice(4, -1);
            const keys: Record<string, string> = { Pro: 'pro', 'Max 5x': 'max5x', 'Max 20x': 'max20x', 'Team Standard': 'teamStandard', 'Team Premium': 'teamPremium' };
            months.forEach((r, i) => heads.forEach((hd, j) => {
                const k = keys[hd.replace(/ \(.*$/, '')]!;
                assert.equal(r[4 + j], times(e.plan[i].multiples[k]), `${r[0]} × ${hd}`);
            }));
            if (name === 'all') {
                const foot = rows('.months tfoot tr')[0]!;
                assert.deepEqual(foot.slice(1, 4), [int(plan.total.days), usd(plan.total.cost), usd(plan.total.per30)], 'total');
                const notes = d.$$('.plan-notes p').map(text);
                assert.ok(notes.includes(fill(en.plan.combined, { n: plan.combined.n, price: plan.combined.price, multiple: plan.combined.multiple.toFixed(1) })), notes.join(' | '));
                assert.ok(notes.includes(fill(en.plan.sponsoredNote, { names: plan.sponsored.join(', ') })), notes.join(' | '));
            }
        });

        test('limits: the limit hits and the busiest hours', async () => {
            await show('limits', view);
            // newest first
            assert.deepEqual(d.$$('.hits li').map((li) => [text(li.querySelector('.strong')), text(li.querySelector('.soft'))]), [...e.hits].reverse().map((x: any) => [
                `${x.account}, ${en.limitTypes[x.type]}`, `${longDay(x.local.slice(0, 10))} ${x.local.slice(11)}, ${x.machine}`]));
            const cells = d.$$('.heat-grid .cell').map((c) => c.getAttribute('aria-label') ?? '');
            assert.equal(cells.length, 7 * 24, 'a cell per weekday and hour');
            const want = new Map<number, number>(e.heat.map((x: any) => [WEEKDAYS.indexOf(x.cell.slice(0, 3)) * 24 + Number(x.cell.slice(4)), x.cost]));
            cells.forEach((label, i) => assert.ok(label.endsWith(': ' + usd(want.get(i) ?? 0)), `cell ${WEEKDAYS[Math.floor(i / 24)]} ${i % 24}: ${label}`));
        });
    });

test('limits: today\'s 5-hour blocks, a row per account, each block\'s times, cost and calls', async () => {
    await show('limits');
    const lanes = d.$$('.lanes .lane').map((l) => ({ name: text(l.querySelector('.lane-name')), blocks: [...l.querySelectorAll('.blk')].map((b) => b.getAttribute('aria-label')) }));
    const byAccount = new Map<string, string[]>();
    for (const b of E.page.todayBlocks) {
        const w = E.cli.blocks.find((x: any) => x.account === b.account && x.start === b.start);
        const label = [`${b.account}, ${b.start.slice(11)}–${b.end.slice(11)}`, usd(w.cost), fill(Math.round(w.calls) === 1 ? en.dash.at.calls.one : en.dash.at.calls.other, { n: int(w.calls) }), ...(w.hits ? [plural(T.lm.hitCount, w.hits)] : []), ...(b.active ? [T.lm.open] : [])].join(', ');
        byAccount.set(b.account, [...(byAccount.get(b.account) ?? []), label]);
    }
    assert.deepEqual(new Map(lanes.map((l) => [l.name, l.blocks])), byAccount);
});

test('models: the same tokens on another model, over all of it', async () => {
    await show('models', { period: 'all' });
    const lines = d.$$('.reprice-row').map((r) => [text(r.querySelector('.what')), text(r.querySelector('.mono'))]);
    assert.ok(lines.length > 0, 'shown');
    for (const [what, cost] of lines) {
        const model = Object.keys(E.cli.insights.whatIf).find((m) => what === fill(en.dash.md.ifAll, { model: m }));
        assert.ok(model, `the oracle has no value for "${what}"`);
        assert.equal(cost, usd(E.cli.insights.whatIf[model]), what);
    }
});

test('models: the prices in use', async () => {
    await show('models');
    const got = new Map(rows('.prices tbody tr').map((r) => [r[0], r.slice(1)]));
    // as the table orders them: input, output, write 5m, write 1h, read
    const order = (p: number[]) => [p[0], p[4], p[1], p[2], p[3]].map((v) => String(+v!.toFixed(4)));
    for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5']) assert.deepEqual(got.get(m), order(E.pricing[m]), m);
});

test('sessions: calls by context size, over all of it', async () => {
    await show('sessions', { period: 'all' });
    assert.deepEqual(d.$$('.bucket').map((b) => text(b.querySelector('.soft'))),
        E.page.periods.all.bucketsByRow.map((b: any) => fill(b.calls === 1 ? en.dash.ss.bucket.one : en.dash.ss.bucket.other, { n: int(b.calls), pct: pct(b.costShare) })));
    // the top two sizes hold one call each (c27, c23): singular
    assert.ok(d.$$('.bucket').slice(2).every((b) => text(b.querySelector('.soft')).startsWith('1 call,')), 'one call reads singular');
});

test('machines: days with data, over all of it; the accounts card', async () => {
    await show('machines', { period: 'all' });
    assert.deepEqual(d.$$('.machines .list tbody tr').map((tr) => text(tr.querySelector('td.opt2'))), E.cli.machines.map((m: any) => String(E.status.daysWithData[m.machine])));
    const accounts = new Map(d.$$('.accounts .account-head').map((x) => [...x.children].map(text) as [string, string]));
    for (const a of E.page.periods.all.accounts) assert.equal(accounts.get(a.account), times(a.multiple), a.account);
});

describe('the sidebar', () => {
    for (const p of ['30d', 'month'] as const)
        test(`account cards, ${p}: plan, multiple, cost and share`, async () => {
            await show('overview', { period: p });
            const e = E.page.periods[p];
            const labels = d.$$('.side-accounts .acct').map((b) => b.getAttribute('aria-label'));
            const plans: Record<string, string> = { Personal: fill(T.planPrice, { plan: 'Max 5x', price: '$100' }), Work: fill(T.planPrice, { plan: 'Team Premium', price: '$125' }), Club: T.sponsored };
            assert.deepEqual(labels, [
                `${T.allAccounts}, ${fill(T.accountsPaid, { accounts: plural(T.accountCount, 3), price: '$' + e.paid.price })}, ${times(e.paid.multiple)}, ${usd(e.total)}`,
                ...[...e.accounts].sort((a: any, b: any) => a.account.localeCompare(b.account)).map((a: any) =>
                    `${a.account}, ${plans[a.account]}, ${times(a.multiple)}, ${usd(a.cost)} · ${pct(a.share)}`),
            ]);
        });

    test('the data card: machines and the last sync, the records\' days', async () => {
        await show('overview');
        const dd = d.$$('.data-card dd').map(text);
        assert.equal(dd[0], `${plural(T.scopeMachines, 2)} · ${fill(T.syncToday, { time: E.page.data.lastSync.slice(11) })}`, 'sync');
        assert.equal(dd[2], `${shortDay(E.page.data.recordsFirst)} – ${shortDay(E.page.data.recordsLast)}`, 'records');
    });
});


// ---------- the second, small fixture: limit resets (expected.md §10)

describe('limit resets on the page', () => {
    let resets: Loaded;
    before(async () => {
        resets = await load((await resetsOracle()).data);
    });
    const lane = (b: any) => [`${b.account}, ${b.start.slice(11)}–${b.end.slice(11)}`, usd(b.cost),
        fill(b.calls === 1 ? en.dash.at.calls.one : en.dash.at.calls.other, { n: int(b.calls) }),
        ...(b.hits ? [plural(T.lm.hitCount, b.hits)] : []), ...(b.active ? [T.lm.open] : [])].join(', ');

    test('today\'s blocks: the window cut at the reset\'s start, the reset\'s own window with its hit, the open one', async () => {
        d.page({ loaded: resets, now: RESETS_NOW, timezone: TZ, route: 'limits', lang: 'en', initial: { period: '30d' }, width: 640, room: 1280 });
        await tick();
        assert.deepEqual(d.$$('.lanes .blk').map((b) => b.getAttribute('aria-label')), E.resets.todayBlocks.map(lane));
    });

    test('limit hits: the one recorded by both machines listed once, at its first event', async () => {
        d.page({ loaded: resets, now: RESETS_NOW, timezone: TZ, route: 'limits', lang: 'en', initial: { period: '30d' }, width: 640, room: 1280 });
        await tick();
        assert.deepEqual(d.$$('.hits li').map((li) => [text(li.querySelector('.strong')), text(li.querySelector('.soft'))]), [...E.resets.hits].reverse().map((x: any) => [
            `${x.account}, ${en.limitTypes[x.type]}`, `${longDay(x.local.slice(0, 10))} ${x.local.slice(11)}, ${x.machine}`]));
    });

    test('right now: the open block\'s time left and cost', async () => {
        d.page({ loaded: resets, now: RESETS_NOW, timezone: TZ, route: 'overview', lang: 'en', initial: { period: '30d' }, width: 640, room: 1280 });
        await tick();
        assert.deepEqual(d.$$('.now .block').map((b) => [...b.children].map((c) => text(c))), E.resets.rightNow.map((b: any) =>
            [fill(T.ov.block, { name: b.account }), fill(T.ov.blockLeft, { left: hm(b.minutesLeft), cost: usd(b.cost) })]));
    });
});
