import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import { insightFigures, PERIODS, select, sessions, viewData, type SessionSort } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Sessions } from '../../src/dashboard/screens/sessions.ts';
import { fill, texts as dict } from '../../src/i18n/index.ts';
import { T } from '../../src/core/types.ts';
import { dimensionReport } from '../../src/reports/reports.ts';
import { dom, EMPTY, FILTERS, IST, LOADED, NOW, pc, row, sel, TABLE, tick, tokens } from './fixture.ts';

// The sessions screen (prototype Sessions.dc.html): the sessions as the terminal's sessions report, three sorts, the
// calls by context size and the cache reads past 200K as the terminal's insights report counts them.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none } = d;
const sorts: SessionSort[] = [];
const show = (s = sel(), lang: Lang = 'en', sort: SessionSort = 'cost') => d.show(h(Sessions, { t: textsOf(lang), lang, sel: s, sort, onSort: (k) => sorts.push(k) }));
const sortBy = async (label: string) => {
    $$('.sorts button').find((b) => b.textContent === label)!.click();
    await tick();
};

test('every section of the artboard, in its order', () => {
    show();
    assert.deepEqual($$('section').map((e) => [e.getAttribute('aria-label'), e.querySelector('h2')!.textContent]), [
        ['Sessions', 'Most expensive sessions'],
        ['Calls by context size', 'Calls by context size'],
        ['Context beyond 200K', 'Context beyond 200K'],
    ]);
    assert.equal(text('.list .sub'), '7 sessions. Ids are cut to 8 characters, as in the terminal.');
    assert.equal($('.sorts')!.getAttribute('aria-label'), 'Sort');
    assert.deepEqual($$('.sorts button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]), [['Cost', 'true'], ['Context', 'false'], ['Newest', 'false']]);
});

// Each row: the id, and the project and "machine, account" from the line under it, then the cells' texts
const rows = () => $$('.list tbody tr').map((tr) => {
    const [project, where] = tr.querySelector('.line2')!.textContent!.split(' · ');
    return { id: tr.querySelector('th .mono')!.textContent!, project: project!, where: where!, c: [...tr.children].map((x) => x.textContent!) };
});

test('the list: the terminal\'s sessions report, costliest first, in every period and filter', () => {
    show();
    assert.deepEqual(texts('.list thead th'), ['Session', 'Start', 'Last active', 'Duration', 'Calls', 'Avg context', 'Cost']);
    assert.deepEqual($$('.list thead th').map((th) => [th.className, th.hasAttribute('data-key')]),
        [['nm', true], ['opt2', false], ['opt2', false], ['opt1', false], ['', true], ['opt1', false], ['', true]]);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f);
            show(s);
            const what = `${period} ${JSON.stringify(f)}`;
            const shown = rows().map((r) => [r.id, r.project, r.where.split(', ')[0], r.c[4], r.c[5]!.replace(/above 200K$/, ''), r.c[6]]);
            assert.deepEqual(shown, dimensionReport(dict('en'), s.rows, 'sessions').rows.map(([id, project, machine, , , calls, ctx, cost]) =>
                [id, project, machine, cli.int(calls as number), cli.tokens(ctx as number), cli.usd(cost as number)]), what);
        }
});

test('the list: machine and account, the start and the last activity in local time and the duration from the session\'s notes, else its days', () => {
    show();
    const byId = Object.fromEntries(rows().map((r) => [r.id, [r.where, ...r.c.slice(1, 4)]]));
    assert.deepEqual(byId.s2bbbbbb, ['mac, Work', 'Dec 1 10:12', 'Dec 1 15:52', '5h 40m']);
    assert.deepEqual(byId.s5eeeeee, ['mac, Personal', 'Dec 20 11:00', 'Dec 20 11:35', '35m']);
    assert.deepEqual(byId.s6ffffff, ['pc, Work', 'Dec 10', 'Dec 10', '–']);
    assert.deepEqual(byId.s3cccccc.slice(1, 3), ['Dec 1', 'Dec 14']);
    assert.equal($('.list tbody th')!.getAttribute('title'), sessions(sel()).rows[0]!.id);
    // the contexts past 200K are marked
    const marked = $$('.list tbody tr').filter((tr) => tr.querySelector('.badge')).map((tr) => tr.querySelector('th .mono')!.textContent).sort();
    // the line under the id ends in "…" when it does not fit, whole in its title
    assert.equal($('.list tbody .line2')!.getAttribute('title'), $('.list tbody .line2')!.textContent);
    assert.deepEqual(marked, ['s2bbbbbb', 's4dddddd', 's6ffffff', 's7gggggg']);
    assert.equal(text('.badge'), 'above 200K');
});

test('sorted by cost, context or the latest, as the artboard\'s buttons; the title follows; the order is the page\'s to keep', async () => {
    const s = sel();
    sorts.length = 0;
    show(s, 'en', 'recent');
    await sortBy('Context');
    assert.deepEqual(sorts, ['context']);
    const saved: unknown[] = [];
    d.page({ route: 'sessions', saveView: (v) => saved.push(v?.sessionSort) });
    const ids = () => $$('.list tbody th').map((th) => th.getAttribute('title'));
    assert.deepEqual(ids(), sessions(s, 'cost').rows.map((r) => r.id));
    await sortBy('Context');
    assert.deepEqual(saved, ['context']);
    assert.deepEqual(ids(), sessions(s, 'context').rows.map((r) => r.id));
    assert.equal(ids()[0], 's4dddddddd');
    assert.equal(text('.list h2'), 'Largest-context sessions');
    assert.deepEqual($$('.sorts button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false']);
    await sortBy('Newest');
    assert.deepEqual(ids(), sessions(s, 'recent').rows.map((r) => r.id));
    assert.equal(ids()[0], 's5eeeeeeee');
    assert.equal(text('.list h2'), 'Latest sessions');
    await sortBy('Cost');
    assert.equal(text('.list h2'), 'Most expensive sessions');
});

test('past fifteen sessions, the first fifteen and how many there are', () => {
    const many = viewData([{ ...pc, rows: Array.from({ length: 16 }, (_, i) => row('2026-12-19', 'api', `s${String(i).padStart(9, '0')}`, 'claude-opus-5-5', 'acc-w', tokens(i + 1, 50_000))) }], TABLE);
    show(select(many, '30d', {}, NOW, IST));
    assert.equal($$('.list tbody tr').length, 15);
    assert.equal(text('.list .sub'), 'The first 15 of 16 sessions. Ids are cut to 8 characters, as in the terminal.');
    show(select(many, '30d', {}, NOW, IST), 'tr');
    assert.equal(text('.list .sub'), '16 oturumdan ilk 15. Kimlikler terminaldeki gibi 8 karaktere kısaltıldı.');
    show(select(viewData([{ ...pc, rows: [pc.rows[0]!] }], TABLE), '30d', {}, NOW, IST));
    assert.match(text('.list .sub')!, /^1 session\. /);
});

test('calls by context size and the cache reads past 200K, as the terminal\'s insights report counts them', () => {
    for (const f of FILTERS) {
        const s = sel('all', f);
        const fig = insightFigures({ rows: s.rows, hours: s.hours, limits: s.limits, table: TABLE });
        const v = sessions(s);
        show(s);
        const cost = v.buckets.reduce((a, b) => a + b.cost, 0);
        assert.deepEqual($$('.bucket p').map((p) => [...p.children].map((c) => c.textContent)),
            v.buckets.map((b, i) => [['under 50K', '50K to 200K', '200K to 500K', '500K and over'][i], `${cli.int(fig.buckets[i]!)} ${fig.buckets[i] === 1 ? 'call' : 'calls'}, ${cli.pct(b.cost, cost)} of the cost`]), JSON.stringify(f));
        const widest = Math.max(...v.buckets.map((b) => b.cost));
        assert.deepEqual($$('.bucket .meter div').map((m) => [m.className, m.getAttribute('style')]), v.buckets.map((b, i) => [`k${i}`, `width: ${(b.cost / widest) * 100}%;`]));
        assert.equal(text('.compact .big'), cli.usd(fig.above200k), JSON.stringify(f));
    }
    assert.equal(text('.context .sub'), dict('en').ins.contextTip);
    // the terminal's line around the figure, and nothing more
    assert.equal(texts('.compact p').join(' '), fill(dict('en').ins.above200k, { cost: text('.compact .big')! }));
    assert.equal(text('.compact .sub'), 'Cache reads beyond 200K context cost about');
    assert.equal(text('.compact .small'), '(rough estimate).');
});

test('calls by context size: one call reads singular, in both languages', () => {
    const t = tokens(1, 30_000);
    t[T.ctx50k] = 1;
    const one = select(viewData([{ ...pc, rows: [row('2026-12-20', 'api', 's1', 'claude-opus-5-5', 'acc-w', t)] }], TABLE), '30d', {}, NOW, IST);
    show(one);
    assert.equal($$('.bucket p')[0]!.children[1]!.textContent, '1 call, 100.0% of the cost');
    assert.equal($$('.bucket p')[1]!.children[1]!.textContent, '0 calls, 0.0% of the cost');
    show(one, 'tr');
    assert.equal($$('.bucket p')[0]!.children[1]!.textContent, '1 çağrı, maliyetteki payı 100.0%');
});

test('without data: the list and the context sizes say there is nothing; nothing to save', () => {
    show(sel('30d', {}, EMPTY));
    none('.list .sub');
    none('.list table');
    assert.deepEqual(texts('section > p.muted'), ['No usage in this period.', 'No usage in this period.']);
    assert.equal(text('.compact .big'), '$0.00');
    // records elsewhere: the list says which days they cover
    show(sel({ from: '2026-11-01', to: '2026-11-10' }));
    assert.equal(texts('section > p.muted')[0], 'No usage in this period. Records cover Nov 28 – Dec 20.');
    show(sel({ from: '2026-11-01', to: '2026-11-10' }), 'tr');
    assert.equal(texts('section > p.muted')[0], 'Bu dönemde kullanım yok. Kayıtlar 28 Kas – 20 Ara arasını kapsıyor.');
    // rows without session ids: no session to list, their calls still counted by context size
    show(select(viewData([{ ...pc, rows: [row('2026-12-19', 'x', '(unknown)', 'claude-opus-5-5', 'acc-w', tokens(2, 50_000))] }], TABLE), '30d', {}, NOW, IST));
    assert.equal(texts('section > p.muted').length, 1);
    assert.equal($$('.bucket').length, 4);
});

test('in Turkish', async () => {
    show(sel(), 'tr');
    assert.deepEqual($$('section h2').map((e) => e.textContent), ['En pahalı oturumlar', 'Çağrılar, bağlam boyutuna göre', '200K üstündeki bağlam']);
    assert.deepEqual(texts('.list thead th'), ['Oturum', 'Başlangıç', 'Son etkinlik', 'Süre', 'Çağrı', 'Ort. bağlam', 'Maliyet']);
    const byId = Object.fromEntries(rows().map((r) => [r.id, r.c.slice(1, 4)]));
    assert.deepEqual(byId.s2bbbbbb, ['1 Ara 10:12', '1 Ara 15:52', '5 sa 40 dk']);
    assert.deepEqual(byId.s5eeeeee, ['20 Ara 11:00', '20 Ara 11:35', '35 dk']);
    assert.equal(text('.badge'), '200K üstü');
    assert.deepEqual(texts('.sorts button'), ['Maliyet', 'Bağlam', 'En yeni']);
    assert.match(text('.bucket p')!, /^50K altı\d+ çağrı, maliyetteki payı \d+\.\d%$/);
    assert.equal(texts('.compact p').join(' '), fill(dict('tr').ins.above200k, { cost: text('.compact .big')! }));
    show(sel(), 'tr', 'recent');
    assert.equal(text('.list h2'), 'En yeni oturumlar');
});

test('the page shows the sessions on their route, with a machine that did not load named', () => {
    d.page({ route: 'sessions' });
    assert.equal($('.screen')!.dataset.screen, 'sessions');
    assert.equal($$('.list tbody tr').length, sessions(sel()).rows.length);
    d.page({ route: 'sessions', loaded: { ...LOADED, snaps: [pc], problems: [{ file: 'machines/mac.cc-cost', kind: 'damaged' }] } });
    assert.equal(text('.notices li'), 'machines/mac.cc-cost is damaged, so it is left out.');
    assert.deepEqual($$('.list tbody th').map((th) => th.getAttribute('title')), sessions(select(viewData([pc], TABLE), '30d', {}, NOW, IST)).rows.map((r) => r.id));
});

// a table that may scroll sideways and holds nothing focusable is a named region in the tab order, so the keyboard
// scrolls it too
test('the tables that scroll are reachable by keyboard and named', () => {
    show();
    assert.deepEqual($$('.table-wrap').map((w) => [w.getAttribute('tabindex'), w.getAttribute('role'), w.getAttribute('aria-label')]), [['0', 'region', 'Most expensive sessions']]);
});
