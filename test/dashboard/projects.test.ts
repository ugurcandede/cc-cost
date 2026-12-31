import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import { UNKNOWN } from '../../src/core/types.ts';
import { colorOf, PERIODS, projects, select, viewData } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Projects } from '../../src/dashboard/screens/projects.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { dimensionJson, dimensionReport } from '../../src/reports/reports.ts';
import { dom, EMPTY, FILTERS, IST, LOADED, NOW, pc, sel, TABLE, tick } from './fixture.ts';

// The projects screen (prototype Projects.dc.html): the list as the terminal's projects report, and the chosen project's
// panel, chosen and cleared by mouse and keyboard.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none, cells, focused, key, fire } = d;
const show = (s = sel(), lang: Lang = 'en', dark = false) => d.show(h(Projects, { t: textsOf(lang), lang, dark, sel: s }));
const buttons = () => $$('.list tbody button');
const button = (name: string) => buttons().find((b) => b.textContent === name)!;
const pick = async (name: string) => {
    button(name).click();
    await tick();
};
const clear = async () => {
    $('.detail .icon-btn')!.click();
    await tick();
};
const type = async (q: string) => {
    const input = $('.search input') as unknown as HTMLInputElement;
    input.value = q;
    await fire(input as unknown as Element, 'input');
};

test('every section of the artboard, in its order: the list, then the chosen project', () => {
    show();
    assert.deepEqual($$('.projects > *').map((e) => [e.tagName, e.getAttribute('aria-label')]), [['SECTION', 'Projects'], ['ASIDE', 'Selected project']]);
    assert.equal(text('.list h2'), '4 projects');
    assert.equal($('.search input')!.getAttribute('aria-label'), 'Search projects');
    assert.equal($('.search input')!.getAttribute('placeholder'), 'Search projects');
    // the costliest project is shown first, as the artboard
    assert.equal(text('.detail h2'), 'api');
    assert.deepEqual(buttons().map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false', 'false']);
    assert.equal(buttons()[0]!.getAttribute('tabindex'), '0');
});

test('the list: the terminal\'s projects report, costliest first, in every period and filter', () => {
    show();
    assert.deepEqual(texts('.list thead th'), ['Project', 'Calls', 'Cost', 'Share', 'Sessions', 'Avg context', 'Most used', 'Last active']);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f);
            const p = projects(s).rows;
            show(s);
            const L = dict('en');
            const sessions = new Map(dimensionJson(L, s.rows, 'projects').projects.map((x) => [x.project, x.sessions]));
            assert.deepEqual(cells('.list tbody tr').map((c) => c.slice(0, 6)), dimensionReport(L, s.rows, 'projects').rows.map(([name, calls, ctx, , , cost, share]) =>
                [name, cli.int(calls as number), cli.usd(cost as number), (share as number).toFixed(1) + '%', cli.int(sessions.get(name as string)!), cli.tokens(ctx as number)]),
            `${period} ${JSON.stringify(f)}`);
            assert.deepEqual(cells('.list tbody tr').map((c) => c[6]), p.map((r) => r.model));
        }
});

test('the list: the most used model in its color, the last day as today, yesterday or a date', () => {
    show(sel('all'));
    const at = (name: string) => button(name).closest('tr')!;
    assert.deepEqual(['api', 'web', 'infra', UNKNOWN].map((n) => at(n).lastElementChild!.textContent), ['today', 'Dec 14', 'Dec 10', 'Nov 28']);
    assert.match(at('infra').querySelector('.swatch')!.getAttribute('style')!, new RegExp(colorOf('claude-opus-5-5', []).color.light));
    show(sel('all', { project: ['api'] }, undefined, new Date('2026-12-21T10:00:00Z')), 'tr');
    assert.equal(text('.list tbody td:last-child'), 'dün');
    show(sel('all'), 'en', true);
    assert.match(button('infra').closest('tr')!.querySelector('.swatch')!.getAttribute('style')!, new RegExp(colorOf('claude-opus-5-5', []).color.dark));
});

test('a project chosen: its row marked, its panel with cost, days, models and costliest sessions; chosen again, cleared', async () => {
    const s = sel();
    const detail = projects(s, 'api').detail!;
    show(s);
    assert.equal(button('api').getAttribute('aria-pressed'), 'true');
    assert.equal(button('api').closest('tr')!.className, 'on');
    assert.equal($$('.list tr.on').length, 1);
    assert.equal(text('.detail h2'), 'api');
    assert.equal(text('.detail .big'), cli.usd(detail.cost));
    assert.equal(text('.detail .sub'), `${detail.share.toFixed(1)}% of the total, ${detail.sessions} sessions, last active today`);
    assert.equal(text('.days h3'), 'Daily cost');
    assert.equal($('.bars')!.getAttribute('aria-label'), 'Daily cost of api');
    assert.equal($$('.bar').length, detail.daily.length);
    const max = Math.max(...detail.daily.map((x) => x.cost));
    assert.deepEqual($$('.bar span').map((b) => b.getAttribute('style')), detail.daily.map((x) => `height: ${(x.cost / max) * 100}%;`));
    assert.deepEqual(texts('.detail h3'), ['Daily cost', 'Models', 'Its costliest sessions']);
    assert.deepEqual(cells('.detail .line:not(.top)').map((c) => c.slice(1)), detail.models.map((m) => [m.model, cli.usd(m.cost)]));
    assert.match($('.detail .line .swatch')!.getAttribute('style')!, new RegExp(colorOf(detail.models[0]!.model, []).color.light));
    assert.deepEqual(cells('.detail .top'), detail.top.map((x) => [x.id.slice(0, 8), new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(x.first)), cli.usd(x.cost)]));
    assert.equal($('.detail .top span')!.getAttribute('title'), detail.top[0]!.id);
    assert.equal($('.detail a')!.getAttribute('href'), '#sessions');
    assert.equal(text('.detail a'), 'All sessions');
    // another project
    await pick('web');
    assert.equal(text('.detail h2'), 'web');
    assert.equal(button('api').getAttribute('aria-pressed'), 'false');
    // the same one again: cleared
    await pick('web');
    assert.equal(text('.detail > p'), 'Pick a project to see its days, its models and its costliest sessions.');
});

test('a project chosen is cleared from its panel, and the focus goes back to it in the list', async () => {
    show();
    await pick('infra');
    const x = $('.detail .icon-btn')!;
    assert.equal(x.getAttribute('aria-label'), 'Clear the selection');
    x.click();
    await tick();
    none('.detail h2');
    assert.ok(focused(button('infra')));
    assert.equal(button('infra').getAttribute('tabindex'), '0');
    // hidden by the search, the project is cleared all the same
    await pick('infra');
    await type('we');
    assert.deepEqual(buttons().map((b) => b.textContent), ['web']);
    assert.equal(text('.detail h2'), 'infra');
    $('.detail .icon-btn')!.click();
    await tick();
    none('.detail h2');
});

test('the list is one tab stop: the arrows move inside it; the project chosen is where the tab key lands', async () => {
    show();
    const stops = () => buttons().map((b) => b.getAttribute('tabindex'));
    assert.deepEqual(stops(), ['0', '-1', '-1', '-1']);
    await pick('web');
    assert.equal(buttons()[2]!.textContent, 'web');
    assert.deepEqual(stops(), ['-1', '-1', '0', '-1']);
    buttons()[2]!.focus();
    await tick();
    assert.ok(await key(buttons()[2]!, 'ArrowDown'));
    assert.ok(focused(buttons()[3]));
    assert.deepEqual(stops(), ['-1', '-1', '-1', '0']);
    await key(buttons()[3]!, 'ArrowDown');
    assert.ok(focused(buttons()[3]), 'stays at the last');
    await key(buttons()[3]!, 'Home');
    assert.ok(focused(buttons()[0]));
    await key(buttons()[0]!, 'ArrowUp');
    assert.ok(focused(buttons()[0]), 'stays at the first');
    await key(buttons()[0]!, 'End');
    assert.ok(focused(buttons()[3]));
    await key(buttons()[3]!, 'ArrowLeft');
    assert.ok(focused(buttons()[2]));
    await key(buttons()[2]!, 'ArrowRight');
    assert.ok(focused(buttons()[3]));
    assert.equal(await key(buttons()[3]!, 'a'), false, 'other keys are left to the page');
});

test('the search narrows the list; with no match it says so', async () => {
    show();
    await type('  AP  ');
    assert.deepEqual(buttons().map((b) => b.textContent), ['api']);
    assert.equal(text('.list h2'), '4 projects');
    await type('zzz');
    assert.equal(text('.list .muted'), 'No project matches “zzz”.');
    none('.list table');
    show(sel(), 'tr');
    await type('zzz');
    assert.equal(text('.list .muted'), '“zzz” ile eşleşen proje yok.');
});

test('the days: one tab stop; the day hovered or focused is named below them, else the range', async () => {
    show();
    const bars = () => $$('.bar');
    const n = bars().length;
    assert.match(text('.readout')!, /^November 28\s–\s(December )?20, 2026$/);
    assert.equal($('.readout')!.getAttribute('aria-live'), 'polite');
    assert.ok(!$('.readout')!.hasAttribute('role'));
    assert.deepEqual(bars().map((b) => b.getAttribute('tabindex')).filter((x) => x === '0').length, 1);
    assert.equal(bars()[n - 1]!.getAttribute('tabindex'), '0');
    bars()[n - 1]!.focus();
    await tick();
    assert.equal(text('.readout'), bars()[n - 1]!.getAttribute('aria-label'));
    assert.match(text('.readout')!, /^Dec 20 Sun: \$/);
    assert.ok(await key(bars()[n - 1]!, 'ArrowLeft'));
    assert.ok(focused(bars()[n - 2]));
    assert.match(text('.readout')!, /^Dec 19 Sat: \$/);
    assert.equal(bars()[n - 2]!.getAttribute('tabindex'), '0');
    await key(bars()[n - 2]!, 'Home');
    assert.match(text('.readout')!, /^Nov 28 Sat: \$/);
    bars()[0]!.blur();
    await tick();
    assert.match(text('.readout')!, /^November 28/);
    await fire(bars()[3]!, 'mouseenter');
    assert.match(text('.readout')!, /^Dec 1 Tue: /);
    await fire($('.bars')!, 'mouseleave');
    assert.match(text('.readout')!, /^November 28/);
    // the mouse leaving gives the readout back to the focused day
    bars()[1]!.focus();
    await tick();
    await fire(bars()[3]!, 'mouseenter');
    await fire($('.bars')!, 'mouseleave');
    assert.match(text('.readout')!, /^Nov 29 Sun: /);
    // another project starts afresh: its tab stop on its latest day, the range below
    assert.equal(bars()[1]!.getAttribute('tabindex'), '0');
    await pick('web');
    assert.equal(bars().at(-1)!.getAttribute('tabindex'), '0');
    assert.equal(bars()[1]!.getAttribute('tabindex'), '-1');
    assert.match(text('.readout')!, /^November 28/);
});

test('a project without session ids: the panel says so', async () => {
    show(sel('all'));
    await pick(UNKNOWN);
    assert.equal(text('.detail .sub'), `${projects(sel('all'), UNKNOWN).detail!.share.toFixed(1)}% of the total, 1 session, last active Nov 28`);
    assert.equal(texts('.detail div > .muted').at(-1), 'No session ids recorded for it.');
    none('.detail .top');
});

test('a filter that leaves the chosen project out shows the costliest one left; bringing it back shows it again; cleared stays cleared', async () => {
    let filters = {};
    const Host = () => h(Projects, { t: textsOf('en'), lang: 'en', dark: false, sel: sel('30d', filters) });
    const refilter = async (f: object) => {
        filters = f;
        d.show(h(Host, null));
        await tick();
    };
    d.show(h(Host, null));
    await pick('infra');
    await refilter({ machine: ['mac'] });
    assert.equal(text('.detail h2'), projects(sel('30d', { machine: ['mac'] })).rows[0]!.project);
    assert.equal(button('api').getAttribute('aria-pressed'), 'true');
    await refilter({});
    assert.equal(text('.detail h2'), 'infra');
    // cleared, it stays cleared whatever the filter
    await clear();
    await refilter({ project: ['web'] });
    none('.detail h2');
    assert.equal(text('.detail > p'), 'Pick a project to see its days, its models and its costliest sessions.');
    await refilter({});
    none('.detail h2');
    // a single session, preselected
    d.show(h(Projects, { t: textsOf('en'), lang: 'en', dark: false, sel: sel('30d', {}, viewData([pc], TABLE)) }));
    assert.match(text('.detail .sub')!, /, 1 session, last active Dec 10$/);
});

test('the preselected project follows a filter until the user picks one', async () => {
    let filters = {};
    const Host = () => h(Projects, { t: textsOf('en'), lang: 'en', dark: false, sel: sel('30d', filters) });
    d.show(h(Host, null));
    assert.equal(text('.detail h2'), 'api');
    filters = { project: ['web', 'infra'] };
    d.show(h(Host, null));
    await tick();
    assert.equal(text('.detail h2'), projects(sel('30d', filters)).rows[0]!.project);
});

test('without data: the list says there is nothing, and no panel', () => {
    show(sel('30d', {}, EMPTY));
    assert.equal(text('.list h2'), '0 projects');
    assert.equal(text('.list .muted'), 'No usage in this period.');
    none('.detail');
    // records elsewhere: the days they cover
    show(sel({ from: '2026-11-01', to: '2026-11-10' }));
    assert.equal(text('.list .muted'), 'No usage in this period. Records cover Nov 28 – Dec 20.');
});

test('in Turkish', async () => {
    show(sel(), 'tr');
    assert.equal(text('.list h2'), '4 proje');
    assert.deepEqual(texts('.list thead th'), ['Proje', 'Çağrı', 'Maliyet', 'Pay', 'Oturum', 'Ort. bağlam', 'En çok kullanılan', 'Son etkinlik']);
    assert.match(text('.detail .sub')!, /^toplamdaki payı \d+\.\d%, \d+ oturum, son etkinlik bugün$/);
    assert.deepEqual(texts('.detail h3'), ['Günlük maliyet', 'Modeller', 'En pahalı oturumları']);
    assert.equal($('.detail .icon-btn')!.getAttribute('aria-label'), 'Seçimi kaldır');
    assert.match(text('.readout')!, /^28 Kasım/);
    await clear();
    assert.equal(text('.detail > p'), 'Günlerini, modellerini ve en pahalı oturumlarını görmek için bir proje seç.');
});

test('the page shows the projects on their route, with a machine that did not load named', () => {
    d.page({ route: 'projects' });
    assert.equal($('.screen')!.dataset.screen, 'projects');
    assert.equal(buttons().length, projects(sel()).rows.length);
    d.page({ route: 'projects', loaded: { ...LOADED, snaps: [pc], problems: [{ file: 'machines/mac.cc-cost', kind: 'damaged' }] } });
    assert.equal(text('.notices li'), 'machines/mac.cc-cost is damaged, so it is left out.');
    assert.deepEqual(buttons().map((b) => b.textContent), projects(select(viewData([pc], TABLE), '30d', {}, NOW, IST)).rows.map((r) => r.project));
});
