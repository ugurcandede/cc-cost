import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { h, render } from 'preact';
import { colorOf, GRAY, OTHER, PALETTE, type Split } from '../../src/core/view.ts';
import { DATA } from './fixture.ts';
import { DailyChart, gridStep, HEIGHT, MIN_WIDTH, type DailyProps } from '../../src/dashboard/charts/daily.ts';
import { textsOf } from '../../src/dashboard/i18n.ts';

// The chart alone, with the width and the series a test gives it.

const OPUS = 'claude-opus-5-5', FAST = 'claude-opus-5-5-fast', HAIKU = 'claude-haiku-5-5', NEW = 'claude-new-9';
const SEEN = [HAIKU, NEW, OPUS, FAST];

const day = (d: string, parts: Record<string, number>) => ({ d, parts, total: Object.values(parts).reduce((a, b) => a + b, 0) });
// the series as overview() gives them, split by model
const series = (keys: string[], days: ReturnType<typeof day>[]) => ({ split: 'model' as const, keys, names: keys, days });
const days = (n: number, from = Date.UTC(2026, 10, 21)) =>
    Array.from({ length: n }, (_, i) => day(new Date(from + i * 864e5).toISOString().slice(0, 10), i % 3 ? { [OPUS]: 10 + i, [HAIKU]: 2 } : {}));
const DAILY = {
    split: 'model' as const,
    keys: [OPUS, FAST, HAIKU, NEW],
    names: [OPUS, FAST, HAIKU, NEW],
    days: [day('2026-12-14', { [OPUS]: 40, [FAST]: 10, [HAIKU]: 5 }), day('2026-12-15', {}), day('2026-12-16', { [HAIKU]: 3, [NEW]: 1.5 }),
        day('2026-12-17', { [OPUS]: 0.5, [HAIKU]: 1 })],
};

let win: Window;
beforeEach(() => {
    win = new Window();
});
afterEach(async () => {
    render(null, win.document.body as unknown as Element);
    await win.happyDOM.close();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const splits: Split[] = [];
const show = (over: Partial<DailyProps> = {}) => {
    const props: DailyProps = { t: textsOf('en'), lang: 'en', dark: false, width: 800, daily: DAILY, seen: SEEN, rows: [], empty: 'No usage in this period.', onSplit: (x) => splits.push(x), ...over };
    render(h(DailyChart, props), win.document.body as unknown as Element);
};
const $ = (sel: string) => win.document.querySelector(sel) as unknown as HTMLElement | null;
const $$ = (sel: string) => [...win.document.querySelectorAll(sel)] as unknown as HTMLElement[];
// An element's absence as a boolean: a failed assert.equal(element, null) inspects the element's whole happy-dom graph
// (window, document, every node) to print the diff, and grew to hundreds of GB once
const none = (q: string) => assert.ok(!$(q), `${q} is shown`);
const fire = async (el: Element, type: string) => {
    el.dispatchEvent(new win.Event(type, { bubbles: type !== 'mouseenter' && type !== 'focus' }) as unknown as Event);
    await tick();
};

test('gridStep: the smallest 1, 2, 2.5 or 5 times a power of ten whose four steps clear the tallest bar by a tenth', () => {
    assert.equal(gridStep(100), 50);
    assert.equal(gridStep(55), 20);
    assert.equal(gridStep(40), 20);
    assert.equal(gridStep(9), 2.5, 'a $9 peak: the axis tops at $10');
    assert.equal(gridStep(9.5), 5);
    assert.equal(gridStep(8), 2.5);
    assert.equal(gridStep(0.4), 0.2);
    assert.equal(gridStep(0), 0.005);
    assert.equal(gridStep(1e-9), 0.005);
    const below = (s: number) => { // the step before s in 1, 2, 2.5, 5, 10, …
        const p = 10 ** Math.floor(Math.log10(s) + 1e-9), k = Math.round(s / p);
        return k === 1 ? 0.5 * p : k === 2 ? p : k === 5 ? 2.5 * p : 2 * p;
    };
    for (const max of [0.03, 1, 7, 9, 13, 99, 1234]) {
        assert.ok(gridStep(max) * 4 >= max * 1.1, String(max));
        assert.ok(below(gridStep(max)) * 4 < max * 1.1, `${max}: the smallest`);
    }
});

test('the legend: each model in the series\' order, its color, its total; a fast mode hatched', () => {
    show();
    assert.equal($('.chart-title')!.textContent, 'Daily cost');
    assert.equal($('.legend')!.getAttribute('aria-label'), 'Models');
    assert.deepEqual($$('.legend [role="listitem"]').map((li) => li.textContent), [`${OPUS}$40.50`, `${FAST}$10.00`, `${HAIKU}$9.00`, `${NEW}$1.50`]);
    const swatches = $$('.legend .swatch').map((s) => s.getAttribute('style'));
    assert.match(swatches[0]!, new RegExp(colorOf(OPUS, SEEN).color.light.slice(1)));
    assert.doesNotMatch(swatches[0]!, /repeating-linear-gradient/);
    assert.match(swatches[1]!, /repeating-linear-gradient/);
    // the unlisted model takes the first free color
    assert.equal(colorOf(NEW, SEEN).color, colorOf(NEW, [NEW]).color);
    show({ dark: true });
    assert.match($$('.legend .swatch')[0]!.getAttribute('style')!, new RegExp(colorOf(OPUS, SEEN).color.dark.slice(1)));
});

test('one bar per day, stacked in the legend\'s order from the bottom; the bars sum to the series', () => {
    show();
    const bars = $$('g.day');
    assert.equal(bars.length, 4);
    assert.deepEqual(bars.map((b) => Number(b.dataset.cost)), DAILY.days.map((d) => d.total));
    assert.deepEqual(bars.map((b) => b.getAttribute('aria-label')), ['Dec 14 Mon: $55.00', 'Dec 15 Tue: $0.00', 'Dec 16 Wed: $4.50', 'Dec 17 Thu: $1.50']);
    // one tab stop: the latest day
    assert.deepEqual(bars.map((b) => b.getAttribute('tabindex')), ['-1', '-1', '-1', '0']);
    // the first day: opus at the bottom, then its fast mode with the hatch over it, then haiku with the rounded top
    const first = [...bars[0]!.querySelectorAll('path')];
    assert.deepEqual(first.map((p) => p.getAttribute('data-key') ?? p.getAttribute('fill')), [OPUS, FAST, 'url(#daily-hatch)', HAIKU]);
    assert.equal(first[0]!.getAttribute('fill'), colorOf(OPUS, SEEN).color.light);
    assert.equal(first[2]!.getAttribute('d'), first[1]!.getAttribute('d'));
    assert.match(first[3]!.getAttribute('d')!, /Q/);
    assert.doesNotMatch(first[0]!.getAttribute('d')!, /Q/);
    // heights: the grid runs to 4 × 20, so $40 of opus is half the chart, less the gap above it
    const tops = first.map((p) => Number(/^M[\d.]+,([\d.]+)/.exec(p.getAttribute('d')!)![1]));
    assert.equal(tops[0], HEIGHT / 2 + 2);
    // no cost, no segment; a segment too thin to show beside its gap is left out, its day still counts
    assert.equal(bars[1]!.querySelectorAll('path').length, 0);
    assert.deepEqual([...bars[3]!.querySelectorAll('path')].map((p) => p.getAttribute('data-key')), [HAIKU]);
    assert.equal(win.document.querySelector('pattern')!.id, 'daily-hatch');
});

test('the grid: five amounts from $0, as many decimals as the step needs', () => {
    show();
    assert.deepEqual($$('.grid text').map((x) => x.textContent), ['$0', '$20', '$40', '$60', '$80']);
    show({ daily: series([HAIKU], [day('2026-12-14', { [HAIKU]: 0.3 })]) });
    assert.deepEqual($$('.grid text').map((x) => x.textContent), ['$0', '$0.1', '$0.2', '$0.3', '$0.4']);
});

test('the width is the one given: the svg, the grid and the bars follow it', () => {
    show({ width: 444 });
    const svg = $('svg')!;
    assert.equal(svg.getAttribute('width'), '444');
    assert.equal(svg.getAttribute('viewBox'), `0 0 444 ${HEIGHT + 26}`);
    assert.equal($('.grid line')!.getAttribute('x2'), '444');
    // 400 px for 4 days: slots of 100, a gap of 4
    assert.equal($$('g.day rect')[1]!.getAttribute('x'), '144');
    assert.equal($$('g.day rect')[1]!.getAttribute('width'), '100');
    show({ width: 0 });
    none('svg');
    assert.ok($('.legend'));
});

test('dates under the bars: every day up to a week, then one a week, sparser when the days are narrow', () => {
    show();
    assert.deepEqual($$('.ticks text').map((x) => x.textContent), ['Dec 14', 'Dec 15', 'Dec 16', 'Dec 17']);
    show({ daily: series([OPUS, HAIKU], days(30)), width: 944 });
    assert.deepEqual($$('.ticks text').map((x) => x.textContent), ['Nov 21', 'Nov 28', 'Dec 5', 'Dec 12', 'Dec 19']);
    show({ daily: series([OPUS, HAIKU], days(365)), width: 944 });
    assert.equal($$('.ticks text').length, Math.ceil(365 / 28));
    show({ lang: 'tr', t: textsOf('tr') });
    assert.equal($$('.ticks text')[0]!.textContent, '14 Ara');
});

test('hover or focus shows the day\'s breakdown; leaving or blurring hides it', async () => {
    show();
    none('.tip');
    const bars = $$('g.day');
    await fire(bars[0]!, 'mouseenter');
    assert.equal(bars[0]!.getAttribute('class'), 'day on');
    assert.equal($('.tip-head')!.textContent, 'Dec 14 Mon$55.00');
    assert.deepEqual($$('.tip p:not(.tip-head)').map((p) => p.textContent), [`${OPUS}$40.00`, `${FAST}$10.00`, `${HAIKU}$5.00`]);
    assert.equal($('.tip')!.getAttribute('aria-live'), 'polite');
    assert.ok(!$('.tip')!.hasAttribute('role'));
    // centred on the bar (44 + 189 / 2); on the left half it opens to the right of the bar, on the right half to the left
    assert.match($('.tip')!.getAttribute('style')!, /left: 138.5px.*translateX\(14px\)/);
    await fire($('.plot')!, 'mouseleave');
    none('.tip');
    await fire(bars[3]!, 'focus');
    assert.match($('.tip')!.getAttribute('style')!, /translateX\(calc\(-100% - 14px\)\)/);
    assert.deepEqual($$('.tip p:not(.tip-head)').map((p) => p.textContent), [`${OPUS}$0.50`, `${HAIKU}$1.00`]);
    await fire(bars[3]!, 'blur');
    none('.tip');
    // a day the next series no longer has shows nothing
    await fire(bars[3]!, 'focus');
    show({ daily: { ...DAILY, days: DAILY.days.slice(0, 2) } });
    none('.tip');
});

test('the peak day is labeled above its bar; its multiple as the terminal writes it', () => {
    show({ peak: { d: '2026-12-14', ratio: 2.64 } });
    const peak = $('.peak')!;
    // 8 px above the bar: the dates' 26, then $55 of the grid's $80 over 230 px
    assert.equal(peak.textContent, '2.6× the average');
    assert.match(peak.getAttribute('style')!, /left: 138.5px; bottom: 192.125px/);
    show({ peak: { d: '2026-12-14', ratio: 2.64 }, lang: 'tr', t: textsOf('tr') });
    assert.equal($('.peak')!.textContent, 'ortalamanın 2.6 katı');
    show({ peak: { d: '2026-12-16', ratio: 2 } });
    assert.match($('.peak')!.getAttribute('style')!, /left: 516.5px/);
    // near either end of the plot, kept inside it
    show({ peak: { d: '2026-12-17', ratio: 2 }, width: 300 });
    assert.deepEqual([$('.peak')!.style.right, $('.peak')!.style.left, $('.peak')!.style.transform], ['0px', '', 'none']);
    show({ peak: { d: '2026-12-14', ratio: 2 }, width: 300 });
    assert.deepEqual([$('.peak')!.style.right, $('.peak')!.style.left, $('.peak')!.style.transform], ['', '44px', 'none']);
    show();
    none('.peak');
});

test('without usage the chart says so', () => {
    show({ daily: series([], days(3).map((d) => ({ ...d, parts: {}, total: 0 }))) });
    none('svg');
    none('.legend');
    assert.equal($('.empty')!.textContent, 'No usage in this period.');
    show({ daily: series([], []), t: textsOf('tr'), empty: 'Bu dönemde kullanım yok.' });
    assert.equal($('.empty')!.textContent, 'Bu dönemde kullanım yok.');
    assert.ok(!!$('.splits'), 'the split stays to choose');
});

test('the split: model, account, project or machine, one tab stop; the arrows choose', async () => {
    splits.length = 0;
    show();
    const radios = () => $$('.splits [role="radio"]');
    assert.equal($('.splits')!.getAttribute('aria-label'), 'Split the chart by');
    assert.deepEqual(radios().map((b) => [b.textContent, b.getAttribute('aria-checked'), b.getAttribute('tabindex')]),
        [['Model', 'true', '0'], ['Account', 'false', '-1'], ['Project', 'false', '-1'], ['Machine', 'false', '-1']]);
    radios()[2]!.click();
    await tick();
    const key = async (k: string) => {
        radios()[0]!.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
        await tick();
    };
    await key('ArrowRight');
    await key('ArrowLeft'); // wraps to the last
    await key('End');
    await key('Home');
    await key('x');
    assert.deepEqual(splits, ['project', 'account', 'machine', 'machine', 'model']);
    assert.ok(win.document.activeElement === (radios()[0] as unknown));
    show({ t: textsOf('tr') });
    assert.deepEqual(radios().map((b) => b.textContent), ['Model', 'Hesap', 'Proje', 'Makine']);
});

test('split by project: the costliest seven in the palette\'s order over all the data, the rest gray, hatched and named "Other"; legend and tooltip name each', async () => {
    const rows = DATA.rows; // cost over all the data: api, infra, web, (unknown)
    const daily = { split: 'project' as const, keys: ['web', 'api', OTHER], names: ['web', 'api', OTHER],
        days: [day('2026-12-14', { web: 5, api: 10, [OTHER]: 2 }), day('2026-12-15', { api: 1 })] };
    show({ daily, rows });
    assert.equal($('.legend')!.getAttribute('aria-label'), 'Projects');
    assert.deepEqual($$('.legend [role="listitem"]').map((li) => li.textContent), ['web$5.00', 'api$11.00', 'Other$2.00']);
    const fills = $$('g.day')[0]!.querySelectorAll('path');
    assert.deepEqual([...fills].map((p) => p.getAttribute('fill')), [PALETTE[2]!.light, PALETTE[0]!.light, GRAY.light, 'url(#daily-hatch)']);
    assert.match($$('.legend .swatch')[2]!.getAttribute('style')!, /repeating-linear-gradient/);
    // the legend adds up to the bars
    assert.equal(15 + 1 + 2, [...$$('g.day')].reduce((a, g) => a + Number(g.dataset.cost), 0));
    await fire($$('g.day')[0]!, 'mouseenter');
    assert.deepEqual($$('.tip p:not(.tip-head) .name').map((n) => n.textContent), ['web', 'api', 'Other']);
    show({ daily: { ...daily, keys: ['acc-w'], names: ['Work'], split: 'account', days: [day('2026-12-14', { 'acc-w': 1 })] }, rows, t: textsOf('tr') });
    assert.equal($('.legend')!.getAttribute('aria-label'), 'Hesaplar');
    assert.equal($('.legend [role="listitem"]')!.textContent, 'Work$1.00');
    assert.equal($('g.day path')!.getAttribute('fill'), PALETTE[0]!.light);
});

test('the bars are one tab stop: arrows, Home and End move the focus and the details with it', async () => {
    show();
    const bars = () => $$('g.day');
    const key = async (el: Element, k: string) => {
        const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
        el.dispatchEvent(e as unknown as Event);
        await tick();
        return e.defaultPrevented;
    };
    bars()[3]!.focus();
    await tick();
    assert.equal(win.document.activeElement, bars()[3] as unknown);
    assert.ok(await key(bars()[3]!, 'ArrowLeft'));
    assert.ok(win.document.activeElement === (bars()[2] as unknown));
    assert.equal($('.tip-head')!.textContent, 'Dec 16 Wed$4.50');
    // the tab stop follows the focus
    assert.deepEqual(bars().map((b) => b.getAttribute('tabindex')), ['-1', '-1', '0', '-1']);
    await key(bars()[2]!, 'Home');
    assert.ok(win.document.activeElement === (bars()[0] as unknown));
    await key(bars()[0]!, 'ArrowLeft');
    assert.ok(win.document.activeElement === (bars()[0] as unknown), 'stays at the first');
    await key(bars()[0]!, 'End');
    await key(bars()[3]!, 'ArrowRight');
    assert.ok(win.document.activeElement === (bars()[3] as unknown), 'stays at the last');
    await key(bars()[3]!, 'ArrowRight');
    // other keys are left to the page
    assert.equal(await key(bars()[3]!, 'a'), false);
    // the mouse passing over another day and leaving the plot gives the details back to the focused day
    await fire(bars()[0]!, 'mouseenter');
    assert.equal($('.tip-head')!.textContent, 'Dec 14 Mon$55.00');
    await fire($('.plot')!, 'mouseleave');
    assert.equal($('.tip-head')!.textContent, 'Dec 17 Thu$1.50');
    // a series with fewer days keeps a tab stop
    show({ daily: { ...DAILY, days: DAILY.days.slice(0, 2) } });
    assert.deepEqual(bars().map((b) => b.getAttribute('tabindex')), ['-1', '0']);
});

test('below the minimum width the chart keeps its minimum, so no bar has a negative size', () => {
    show({ width: 30 });
    assert.equal($('svg')!.getAttribute('width'), String(MIN_WIDTH));
    assert.ok($$('g.day rect').every((r) => Number(r.getAttribute('width')) > 0));
});

test('the first opening: each day is numbered for the bars\' stagger, and the figure is marked only when the page asks', () => {
    show();
    assert.deepEqual($$('g.day').map((g) => g.style.getPropertyValue('--i')), ['0', '1', '2', '3']);
    assert.equal($('.daily')!.className, 'daily');
    show({ intro: true });
    assert.equal($('.daily')!.className, 'daily intro');
    show({ intro: false });
    assert.equal($('.daily')!.className, 'daily');
});
