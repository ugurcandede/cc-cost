import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as cli from '../../src/cli/format.ts';
import { dateRange, dayMonth, dayShort, int, monthName, pct, rate, times, tokens, usd, weekday } from '../../src/dashboard/format.ts';

// The page writes amounts as the terminal does; the terminal's helpers use node:util, so the page has its own copies.

test('amounts, shares, counts and token counts read as in the terminal', () => {
    for (const n of [0, 0.004, 0.005, 1, 12.345, 1234.5, 1_234_567.891]) assert.equal(usd(n), cli.usd(n), String(n));
    for (const [part, whole] of [[0, 1], [1, 3], [47.75, 100], [100, 100]] as const) assert.equal(pct((part / whole) * 100), cli.pct(part, whole));
    for (const n of [0, 7.5, 999, 1000, 1_234_567]) assert.equal(int(n), cli.int(n), String(n));
    for (const n of [0.1, 0.125, 6.25, 25, 0.30000000000000004, 1.23456789]) assert.equal(rate(n), cli.rate(n), String(n));
    for (const n of [0, 12.4, 999, 1000, 312_000, 1_250_000, 3_400_000_000]) assert.equal(tokens(n), cli.tokens(n), String(n));
});

test('multiples as the terminal writes them, a dot in every language; – for none', () => {
    assert.equal(times(2.06), '2.1×');
    assert.equal(times(12), '12.0×');
    assert.equal(times(undefined), '–');
});

test('dates in the page\'s language', () => {
    assert.equal(dayMonth('en', '2026-12-09'), 'December 9');
    assert.equal(dayMonth('tr', '2026-12-09'), '9 Aralık');
    assert.equal(dayShort('en', '2026-11-19'), 'Nov 19');
    assert.equal(dayShort('tr', '2026-11-19'), '19 Kas');
    assert.equal(weekday('en', '2026-12-20'), 'Sun');
    assert.equal(weekday('tr', '2026-12-20'), 'Paz');
    assert.equal(monthName('tr', '2026-12-20'), 'Aralık');
    assert.equal(dateRange('en', '2026-12-20', '2026-12-20'), 'December 20, 2026');
    assert.match(dateRange('en', '2026-11-21', '2026-12-20'), /^November 21\s–\s(December )?20, 2026$/);
});
