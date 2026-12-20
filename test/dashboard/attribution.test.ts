import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import type { Snapshot } from '../../src/core/types.ts';
import { attribution, PERIODS, viewData } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Attribution } from '../../src/dashboard/screens/attribution.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { dimensionReport } from '../../src/reports/reports.ts';
import { dom, EMPTY, FILTERS, mac, pc, row, sel, TABLE, tokens } from './fixture.ts';

// The agents and tools screen (prototype Attribution.dc.html): the main thread and subagents, skills, MCP servers, each
// as the terminal's agents, skills and mcp reports.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none } = d;

// The fixture's machines, with calls made by subagents, after a skill and through MCP servers
const tools: Snapshot = {
    ...mac,
    rows: [
        ...mac.rows,
        row('2026-12-18', 'api', 's9iiiiiiii', 'claude-opus-5-5', 'acc-w', tokens(7, 90_000), { a: 'Explore', k: 'brainstorming' }),
        row('2026-12-18', 'api', 's9iiiiiiii', 'claude-sonnet-5-5', 'acc-w', tokens(1, 40_000), { a: 'Plan', x: 'context7' }),
        row('2026-12-19', 'web', 's3cccccccc', 'claude-haiku-5-5', 'acc-p', tokens(3, 60_000), { k: 'writing-plans', x: 'jetbrains' }),
        row('2026-12-20', 'web', 's3cccccccc', 'claude-haiku-5-5', 'acc-p', tokens(2, 60_000), { x: 'context7' }),
    ],
};
const DATA = viewData([tools, pc], TABLE);
const show = (s = sel('30d', {}, DATA), lang: Lang = 'en') => d.show(h(Attribution, { t: textsOf(lang), sel: s }));
const lines = (cls: string) => $$(`.${cls} li`).map((li) => [...li.querySelectorAll('.group-line span')].map((s) => s.textContent));

test('every section of the artboard, in its order: the lead, then agents, skills and MCP servers', () => {
    show();
    assert.equal(text('.intro'), textsOf('en').at.intro);
    assert.deepEqual($$('.groups-grid > section').map((s) => [s.getAttribute('aria-label'), s.querySelector('h2')!.textContent]), [
        ['Main thread and subagents', 'Main thread and subagents'], ['Skills', 'Skills'], ['MCP servers', 'MCP servers'],
    ]);
    assert.deepEqual(texts('.groups-grid .sub').slice(1), ['The calls after a skill is triggered count toward it.', 'Calls whose tool comes from an MCP server.']);
});

test('each group as the terminal\'s agents, skills and mcp reports, its share included, in every period and filter', () => {
    const L = dict('en');
    const want = (dim: 'agents' | 'skills' | 'mcp', s: ReturnType<typeof sel>) => dimensionReport(L, s.rows, dim).rows
        .filter(([name]) => name !== L.dash.none)
        .map(([name, calls, , , , cost, share]) => [name, `${cli.int(calls as number)} ${calls === 1 ? 'call' : 'calls'}`, cli.usd(cost as number), `${(share as number).toFixed(1)}%`]);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA);
            show(s);
            for (const [cls, dim] of [['agents', 'agents'], ['skills', 'skills'], ['mcp', 'mcp']] as const) {
                if (want(dim, s).length) assert.deepEqual(lines(cls), want(dim, s), `${cls} ${period} ${JSON.stringify(f)}`);
                else assert.ok(!$(`.${cls} li`), `${cls} ${period}`);
            }
        }
});

test('the main thread by its name, the share from subagents, bars against the costliest', () => {
    const s = sel('30d', {}, DATA);
    const a = attribution(s);
    show(s);
    assert.equal(lines('agents')[0]![0], 'main thread');
    assert.equal(text('.agents .sub'), `${((a.subagents / a.total) * 100).toFixed(1)}% of the cost comes from subagents.`);
    assert.deepEqual($$('.mcp .meter div').map((b) => b.getAttribute('style')), a.mcp.map((m) => `width: ${(m.cost / a.mcp[0]!.cost) * 100}%;`));
    // one call
    assert.deepEqual(lines('agents').find((l) => l[0] === 'Plan')!.slice(0, 2), ['Plan', '1 call']);
});

test('a group whose costliest line cost nothing draws empty bars, never NaN', () => {
    const zero = { ...mac, rows: [row('2026-12-20', 'api', 's1', 'claude-opus-5-5', 'acc-w', new Array(14).fill(0), { k: 'free-skill' })] };
    show(sel('30d', {}, viewData([zero], TABLE)));
    assert.deepEqual($$('.groups-list .meter div').map((b) => b.getAttribute('style')), ['width: 0%;', 'width: 0%;']);
});

test('without skills or MCP servers, each says so; without data, every group does', () => {
    show(sel('30d'));
    assert.equal(text('.agents .sub'), '0.0% of the cost comes from subagents.');
    assert.equal(text('.skills .muted'), 'No skill in this period.');
    assert.equal(text('.mcp .muted'), 'No MCP server in this period.');
    show(sel('30d', {}, EMPTY));
    assert.equal(text('.agents .muted'), 'No usage in this period.');
    none('.agents li');
});

test('in Turkish', () => {
    show(sel('30d', {}, DATA), 'tr');
    assert.deepEqual(texts('.groups-grid h2'), ['Ana akış ve alt ajanlar', 'Skill\'ler', 'MCP sunucuları']);
    assert.deepEqual(lines('agents')[0]!.slice(0, 1), ['ana akış']);
    assert.match(lines('agents')[0]![1]!, /^\d[\d,]* çağrı$/);
    assert.match(text('.agents .sub')!, /^Maliyetin \d+\.\d% kadarı alt ajanlardan geliyor\.$/);
    show(sel('30d', {}, EMPTY), 'tr');
    assert.equal(text('.skills .muted'), 'Bu dönemde Skill yok.');
});

test('the page shows it on its route', () => {
    d.page({ route: 'attribution' });
    assert.equal($('.screen')!.dataset.screen, 'attribution');
    assert.equal(text('h1'), 'Agents and tools');
    assert.equal(lines('agents')[0]![0], 'main thread');
});
