import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import { colorOf, models, PERIODS, select, viewData } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Models } from '../../src/dashboard/screens/models.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { dimensionReport } from '../../src/reports/reports.ts';
import { dom, EMPTY, FILTERS, IST, LOADED, NOW, pc, row, sel, TABLE, tokens } from './fixture.ts';

// The models screen (prototype Models.dc.html). The figures come from core/view.ts; here: every section of the artboard
// in its order, the numbers as the terminal writes them, colors that never move.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none, cells } = d;
const show = (s = sel(), lang: Lang = 'en', dark = false) => d.show(h(Models, { t: textsOf(lang), lang, dark, sel: s }));

const sections = () => $$('.models > section, .models > div > section');
const body = (i: number) => sections()[i]!;

test('every section of the artboard, in its order', () => {
    show();
    assert.deepEqual(sections().map((s) => [s.getAttribute('aria-label'), s.querySelector('h2')!.textContent]), [
        ['Cost by model', 'Cost by model'],
        ['Where each model\'s money goes', 'Where each model\'s money goes'],
        ['The same tokens on another model', 'The same tokens on another model'],
        ['Prices in use ($/MTok)', 'Prices in use ($/MTok)'],
    ]);
});

test('cost by model: the terminal\'s models report, costliest first, in every period and filter', () => {
    show();
    assert.deepEqual(texts('.by-model thead th'), ['Model', 'Cost', 'Share', 'Calls', 'Avg context', 'Cache read', 'Output']);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f);
            show(s);
            const cli_ = dimensionReport(dict('en'), s.rows, 'models').rows;
            const shown = $$('.by-model tbody tr').map((tr) => [tr.querySelector('.name')!.textContent, ...[...tr.children].slice(1).map((c) => c.textContent)]);
            assert.deepEqual(shown, cli_.map(([m, calls, ctx, read, out, cost, share]) =>
                [m, cli.usd(cost as number), (share as number).toFixed(1) + '%', cli.int(calls as number), cli.tokens(ctx as number), cli.tokens(read as number), cli.tokens(out as number)]),
            `${period} ${JSON.stringify(f)}`);
        }
});

test('cost by model: the share bar against the costliest, a note for tokens at a higher tier, colors and the fast hatch', () => {
    const s = sel('all');
    const m = models(s);
    show(s);
    const rows = $$('.by-model tbody tr');
    assert.deepEqual(rows.map((r) => r.querySelector('.share-bar span')!.getAttribute('style')), m.rows.map((r) => `width: ${(r.cost / m.rows[0]!.cost) * 100}%;`));
    const haiku = rows.find((r) => r.querySelector('.name')!.textContent === 'claude-haiku-5-5')!;
    assert.equal(haiku.querySelector('.note')!.textContent, '2.0M tokens at the long-context price');
    assert.equal(rows.filter((r) => r.querySelector('.note')).length, 1);
    const swatch = (name: string) => rows.find((r) => r.querySelector('.name')!.textContent === name)!.querySelector('.swatch')!.getAttribute('style')!;
    assert.match(swatch('claude-opus-5-5'), new RegExp(`^background: ${colorOf('claude-opus-5-5', []).color.light}`));
    assert.match(swatch('claude-opus-5-5-fast'), /repeating-linear-gradient/);
    assert.doesNotMatch(swatch('claude-opus-5-5'), /repeating-linear-gradient/);
    show(s, 'en', true);
    assert.match($('.by-model .swatch')!.getAttribute('style')!, new RegExp(colorOf(m.rows[0]!.model, []).color.dark));
});

test('a filter that hides a model leaves every other model\'s color where it was', () => {
    const colors = () => Object.fromEntries($$('.by-model tbody tr').map((r) => [r.querySelector('.name')!.textContent, r.querySelector('.swatch')!.getAttribute('style')]));
    show(sel('all'));
    const all = colors();
    show(sel('all', { model: ['claude-fable-5-2', 'claude-sonnet-5-5'] }));
    const some = colors();
    assert.deepEqual(Object.keys(some).sort(), ['claude-fable-5-2', 'claude-sonnet-5-5']);
    for (const [k, v] of Object.entries(some)) assert.equal(v, all[k], k);
});

test('where the money goes: the four token types, each model\'s split as text, label and bar', () => {
    const s = sel();
    const m = models(s);
    show(s);
    assert.equal($('.kinds')!.getAttribute('aria-label'), 'Token types');
    assert.deepEqual(texts('.kinds [role="listitem"]'), ['Uncached input', 'Cache write', 'Cache read', 'Output']);
    assert.deepEqual($$('.kinds .swatch').map((k) => k.className), ['swatch k0', 'swatch k1', 'swatch k2', 'swatch k3']);
    const mixes = $$('.mix-row');
    assert.deepEqual(mixes.map((x) => x.querySelector('.mix-head')!.textContent), m.rows.map((r) =>
        r.model + ['input', 'write', 'read', 'output'].map((k, i) => `${k} ${r.mix[i]!.toFixed(1)}%`).join(', ')));
    const first = m.rows[0]!;
    assert.equal(mixes[0]!.querySelector('.mix-bar')!.getAttribute('aria-label'),
        `${first.model}: ` + ['Uncached input', 'Cache write', 'Cache read', 'Output'].map((k, i) => `${k} ${first.mix[i]!.toFixed(1)}%`).join(', '));
    // a part with nothing in it is not drawn
    const parts = mixes[0]!.querySelectorAll('.mix-bar span');
    assert.deepEqual([...parts].map((p) => [p.className, p.getAttribute('style')]),
        first.mix.flatMap((v, i) => (v > 0 ? [[`k${i}`, `width: ${v}%;`]] : [])));
    // a model whose calls bought only output: one part
    const only = viewData([{ ...pc, rows: [row('2026-12-19', 'x', 's', 'claude-opus-5-5', 'acc-w', tokens(1, 2100).map((v, i) => ([0, 1, 2, 3].includes(i) ? 0 : v)))] }], TABLE);
    show(select(only, '30d', {}, NOW, IST));
    assert.equal($$('.mix-bar span').length, 1);
});

test('the same tokens on another model: in the table\'s order, with the change against what it cost', () => {
    const s = sel('all');
    const m = models(s);
    show(s);
    const order = m.rows.map((r) => r.model.replace(/-fast$/, '')).filter((x, i, a) => a.indexOf(x) === i);
    assert.deepEqual(texts('.reprice .what'), order.map((x) => `If it all ran on ${x}`));
    const byModel = new Map(m.reprice.map((w) => [w.model, w]));
    assert.deepEqual(cells('.reprice-row').map((c) => c.slice(1)), order.map((x) => {
        const w = byModel.get(x)!, change = Math.round(w.change * 100);
        return [cli.usd(w.cost), change > 0 ? `+${change}%` : `−${-change}%`];
    }));
    assert.deepEqual($$('.reprice .change').map((c) => c.className), order.map((x) => `change ${byModel.get(x)!.change > 0 ? 'up' : 'down'}`));
    assert.equal(text('.reprice > p'), 'If all of the usage had run on one model. Tokenizers differ, so it is a rough comparison.');
    assert.ok(texts('.reprice .change').some((c) => c.startsWith('−')), 'a cheaper model is shown with a minus sign');
    // a change that rounds to 0 is flat: no sign, no color, never -0
    const near = viewData([{ ...pc, rows: [row('2026-12-19', 'x', 's1', 'claude-opus-5-5', 'acc-w', tokens(1000, 50_000)), row('2026-12-19', 'x', 's2', 'claude-sonnet-5-5', 'acc-w', tokens(1, 50_000))] }], TABLE);
    show(select(near, '30d', {}, NOW, IST));
    assert.equal(text('.reprice .change'), '0%');
    assert.equal($('.reprice .change')!.className, 'change');
    // one model: nothing to set against
    show(sel('30d', { model: ['claude-sonnet-5-5'] }));
    assert.equal(text('.reprice .muted'), 'Only one model in use.');
    none('.reprice-row');
});

test('prices in use: every price each model in use is charged at, as the terminal\'s pricing table, and where they come from', () => {
    const s = sel('all');
    const m = models(s);
    show(s);
    // input and output first, the cache prices after them, which may scroll
    assert.deepEqual(texts('.prices thead th'), ['Model', 'Input', 'Output', 'Cache write 5 min', 'Cache write 1 h', 'Cache read']);
    const notes: Record<string, string> = { 'claude-haiku-5-5:0': 'up to 100.0K tokens', 'claude-haiku-5-5:100000': 'above 100.0K tokens' };
    assert.deepEqual(cells('.prices tbody tr'), m.prices.map((p) =>
        [p.model + (notes[`${p.model}:${p.above}`] ?? ''), ...[0, 4, 1, 2, 3].map((i) => cli.rate(p.price[i]!))]));
    assert.deepEqual(texts('.prices tbody .note'), ['up to 100.0K tokens', 'above 100.0K tokens']);
    assert.ok(texts('.prices tbody td').includes('0.125'));
    assert.equal(text('.prices .source'), `prices: bundled, fetched ${TABLE.date.slice(0, 10)}`);
    assert.equal(text('.prices > p:last-child'), 'A price of your own (a negotiated rate, a model not listed) goes in pricing.cc-cost in the data folder; every machine uses it.');
});

test('without data: each section says there is nothing', () => {
    show(sel('30d', {}, EMPTY));
    assert.deepEqual(texts('.models section > p.muted'), Array(4).fill('No usage in this period.'));
    none('.by-model table');
    none('.prices table');
    assert.equal(text('.prices .source'), `prices: bundled, fetched ${TABLE.date.slice(0, 10)}`);
});

test('in Turkish', () => {
    show(sel(), 'tr');
    assert.deepEqual(sections().map((s) => s.querySelector('h2')!.textContent),
        ['Modele göre maliyet', 'Her modelin parası nereye gidiyor', 'Aynı token\'lar başka modelde', 'Kullanılan fiyatlar ($/MTok)']);
    assert.deepEqual(texts('.by-model thead th'), ['Model', 'Maliyet', 'Pay', 'Çağrı', 'Ort. bağlam', 'Önbellek okuma', 'Çıktı']);
    assert.match(text('.mix-head')!, /girdi \d+\.\d%, yazma/);
    assert.match(text('.reprice .what')!, /^Hepsi claude-opus-5-5 ile çalışsaydı$/);
    assert.equal(text('.prices .source'), `fiyatlar: paketle gelen, ${TABLE.date.slice(0, 10)} tarihinde çekildi`);
    assert.equal(texts('.prices tbody .note')[0], '100.0K token\'a kadar');
});

test('the page shows the models on their route, with a machine that did not load named', () => {
    d.page({ route: 'models' });
    assert.equal($('.screen')!.dataset.screen, 'models');
    assert.equal($$('.screen .by-model tbody tr').length, models(sel()).rows.length);
    d.page({ route: 'models', themePref: 'dark' });
    assert.match($('.by-model .swatch')!.getAttribute('style')!, new RegExp(colorOf(models(sel()).rows[0]!.model, []).color.dark));
    d.page({ route: 'models', loaded: { ...LOADED, snaps: [pc], problems: [{ file: 'machines/mac.cc-cost', kind: 'damaged' }] } });
    assert.equal(text('.notices li'), 'machines/mac.cc-cost is damaged, so it is left out.');
    assert.deepEqual($$('.by-model tbody .name').map((n) => n.textContent), models(select(viewData([pc], TABLE), '30d', {}, NOW, IST)).rows.map((r) => r.model));
});

// a table that may scroll sideways and holds nothing focusable is a named region in the tab order, so the keyboard
// scrolls it too
test('the tables that scroll are reachable by keyboard and named', () => {
    show();
    assert.deepEqual($$('.table-wrap').map((w) => [w.getAttribute('tabindex'), w.getAttribute('role'), w.getAttribute('aria-label')]), [['0', 'region', 'Cost by model'], ['0', 'region', 'Prices in use ($/MTok)']]);
});
