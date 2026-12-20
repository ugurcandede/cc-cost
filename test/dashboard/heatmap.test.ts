import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Heatmap } from '../../src/dashboard/charts/heatmap.ts';
import { dom } from './fixture.ts';

// The weekday × hour heat map: a cell per hour of each weekday from Monday, the artboard's five steps of color, one tab stop with the
// arrow keys moving along a row and between rows, the cell hovered or focused named below.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none, focused, key, fire } = d;

const grid = () => {
    const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
    heat[0]![10] = 8; // Monday 10:00, the costliest
    heat[0]![11] = 2;
    heat[1]![10] = 4.5;
    heat[2]![10] = 5;
    heat[6]![23] = 0.5;
    return heat;
};
const show = (heat = grid(), lang: Lang = 'en') => d.show(h(Heatmap, { t: textsOf(lang), lang, heat, max: Math.max(...heat.flat()) }));
const cells = () => $$('.cell');

test('a row per weekday from Monday, a cell per hour; five steps, the share of the costliest cell rounded to a quarter', () => {
    show();
    assert.equal(cells().length, 168);
    assert.deepEqual(texts('.heat-grid .day'), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.deepEqual(texts('.heat-grid .hour'), ['00', '', '', '03', '', '', '06', '', '', '09', '', '', '12', '', '', '15', '', '', '18', '', '', '21', '', '']);
    assert.equal($('.heat-grid')!.getAttribute('role'), 'group');
    assert.equal($('.heat-grid')!.getAttribute('aria-label'), 'Cost by weekday and hour');
    const cls = (i: number) => cells()[i]!.className;
    // 8/8 → 4, 2/8 → 1, 4.5/8 → 2.25 → 2, 5/8 → 2.5 → 3, 0.5/8 → 0.25 → 0: blank, as nothing is
    assert.deepEqual([cls(10), cls(11), cls(24 + 10), cls(48 + 10), cls(167), cls(0)], ['cell q4', 'cell q1', 'cell q2', 'cell q3', 'cell q0', 'cell q0']);
    assert.equal(cells()[10]!.getAttribute('aria-label'), 'Mon 10:00–11:00: $8.00');
    assert.equal(cells()[167]!.getAttribute('aria-label'), 'Sun 23:00–00:00: $0.50');
    assert.equal(text('.readout'), 'Busiest: Mon 10:00–11:00: $8.00');
    // announced politely, not as a status on every arrow key
    assert.equal($('.readout')!.getAttribute('aria-live'), 'polite');
    assert.ok(!$('.readout')!.hasAttribute('role'));
});

test('one tab stop; left and right move along the hours, up and down between days, never past the edges', async () => {
    show();
    assert.equal(cells().filter((c) => c.getAttribute('tabindex') === '0').length, 1);
    const at = cells()[167]!;
    assert.equal(at.getAttribute('tabindex'), '0');
    at.focus();
    await fire(at, 'focus');
    assert.equal(text('.readout'), 'Sun 23:00–00:00: $0.50');
    assert.equal(cells()[167]!.className, 'cell q0 on');
    assert.ok(await key(cells()[167]!, 'ArrowDown'));
    assert.ok(focused(cells()[167]), 'stays on the last row');
    await key(cells()[167]!, 'ArrowUp');
    assert.ok(focused(cells()[143]));
    await key(cells()[143]!, 'ArrowLeft');
    assert.ok(focused(cells()[142]));
    await key(cells()[142]!, 'Home');
    assert.ok(focused(cells()[0]));
    await key(cells()[0]!, 'ArrowUp');
    assert.ok(focused(cells()[0]), 'stays on the first row');
    await key(cells()[0]!, 'ArrowDown');
    assert.ok(focused(cells()[24]));
    assert.equal(text('.readout'), 'Tue 00:00–01:00: $0.00');
    assert.equal(cells()[24]!.getAttribute('tabindex'), '0');
    await key(cells()[24]!, 'End');
    assert.ok(focused(cells()[167]));
    assert.equal(await key(cells()[167]!, 'x'), false);
});

test('hover names a cell; leaving the map goes back to the costliest', async () => {
    show();
    await fire(cells()[34]!, 'mouseenter');
    assert.equal(text('.readout'), 'Tue 10:00–11:00: $4.50');
    await fire($('.heat-grid')!, 'mouseleave');
    assert.equal(text('.readout'), 'Busiest: Mon 10:00–11:00: $8.00');
});

test('nothing recorded: it says so; in Turkish', () => {
    show(Array.from({ length: 7 }, () => new Array<number>(24).fill(0)));
    none('.heat-grid');
    assert.equal(text('.muted'), 'No usage in this period.');
    show(grid(), 'tr');
    assert.deepEqual(texts('.heat-grid .day'), ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']);
    assert.equal(text('.readout'), 'En yoğun: Pzt 10:00–11:00: $8.00');
});
