import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { BETA, beta, int, markBeta, painter, pct, shortDate, shortDay, table, tilde, tokens, usd } from '../../src/cli/format.ts';
import { en } from '../../src/i18n/en.ts';
import { tr } from '../../src/i18n/tr.ts';

const plain = painter(false);
const color = painter(true);

test('painter: ANSI codes when color is on, whatever the process stdout is; plain text when off', () => {
    assert.equal(color('yellow', 'x'), '\x1b[33mx\x1b[39m');
    assert.equal(color(['bold', 'cyan'], 'x'), '\x1b[1m\x1b[36mx\x1b[39m\x1b[22m');
    assert.equal(plain('yellow', 'x'), 'x');
    assert.equal(plain(['bold', 'cyan'], 'x'), 'x');
});

test('beta: yellow with color, the bare word without', () => {
    assert.equal(BETA, 'beta');
    assert.equal(beta(color), '\x1b[33mbeta\x1b[39m');
    assert.equal(beta(plain), 'beta');
    assert.equal(markBeta(color, 'Team beta, betamax'), 'Team \x1b[33mbeta\x1b[39m, betamax');
    assert.equal(markBeta(plain, 'Team beta'), 'Team beta');
});

test('numbers: en-US separators in every language', () => {
    assert.equal(usd(1234.5), '$1,234.50');
    assert.equal(usd(0), '$0.00');
    assert.equal(int(1234567.6), '1,234,568');
    assert.equal(pct(1, 3), '33.3%');
    assert.equal(pct(5, 0), '0.0%');
    assert.equal(tokens(2_345_000_000), '2.35B');
    assert.equal(tokens(1_250_000), '1.3M');
    assert.equal(tokens(1500), '1.5K');
    assert.equal(tokens(999.4), '999');
});

test('table: first column left, the rest right, head bold, rule dim, foot after a second rule', () => {
    const out = table(plain, ['Name', 'Cost', 'Note'], [['a', '$1.00', 'x'], ['long name', '$10.00', 'yy']], { foot: ['Total', '$11.00', ''], left: [2] });
    assert.equal(out, [
        'Name         Cost  Note',
        '─────────  ──────  ────',
        'a           $1.00  x',
        'long name  $10.00  yy',
        '─────────  ──────  ────',
        'Total      $11.00',
    ].join('\n'));
});

test('table: painted head, rule, foot and dimmed rows', () => {
    const out = table(color, ['A', 'B'], [['x', '1'], ['y', '2']], { dim: new Set([1]), foot: ['T', '3'] }).split('\n');
    assert.equal(out[0], '\x1b[1mA  B\x1b[22m');
    assert.equal(out[1], '\x1b[2m─  ─\x1b[22m');
    assert.equal(out[2], 'x  1');
    assert.equal(out[3], '\x1b[2my  2\x1b[22m');
    assert.equal(out[4], '\x1b[2m─  ─\x1b[22m');
    assert.equal(out[5], '\x1b[1mT  3\x1b[22m');
    assert.equal(out.length, 6);
});

test('table: cells carrying color codes line up, such as a yellow beta; a short row pads as empty', () => {
    const lines = table(plain, ['Plan', 'Price'], [[`Team Premium ${beta(color)}`, '$125'], ['Max 5x', '$100'], ['Free']]).split('\n');
    const shown = lines.map((l) => stripVTControlCharacters(l));
    assert.equal(shown[2]!.indexOf('$125'), shown[3]!.indexOf('$100'));
    assert.equal(shown[4], 'Free');
});

test('shortDate: today and yesterday by the calendar of the time zone, else day and month; the year only when not this one', () => {
    const now = new Date('2026-12-20T15:39:15Z'); // 18:39 in Istanbul
    const ist = (iso: string, t = en) => shortDate(iso, now, t, 'Europe/Istanbul');
    assert.equal(ist('2026-12-20T10:32:00Z'), 'today 13:32');
    assert.equal(ist('2026-12-19T21:30:00Z'), 'today 00:30', 'past midnight there, though not in UTC');
    assert.equal(ist('2026-12-19T16:43:00Z'), 'yesterday 19:43');
    assert.equal(ist('2026-10-30T18:27:48Z'), '30 Oct 21:27');
    assert.equal(ist('2026-10-30T18:27:48Z', tr), '30 Eki 21:27');
    assert.equal(ist('2026-12-20T10:32:00Z', tr), 'bugün 13:32');
    assert.equal(ist('2026-12-19T16:43:00Z', tr), 'dün 19:43');
    assert.equal(ist('2025-12-20T10:32:00Z'), '20 Dec 2025 13:32');
    // yesterday by the calendar across a month and a year, and a day shortened by daylight saving time
    assert.equal(shortDate('2025-12-31T23:00:00Z', new Date('2026-01-01T08:00:00Z'), en, 'UTC'), 'yesterday 23:00');
    const afterSpringForward = new Date('2026-03-29T22:30:00Z'); // 30 Mar 00:30 in Berlin, after a 23-hour day
    assert.equal(shortDate('2026-03-28T23:30:00Z', afterSpringForward, en, 'Europe/Berlin'), 'yesterday 00:30');
    assert.equal(shortDate('2026-03-28T22:00:00Z', afterSpringForward, en, 'Europe/Berlin'), '28 Mar 23:00');
    assert.equal(shortDate('2026-12-20T00:00:00Z', now, en, 'UTC'), 'today 00:00');
    // not a date: as it is, never an error
    assert.equal(shortDate('garbage', now, en, 'UTC'), 'garbage');
    assert.equal(shortDate('', now, en, 'UTC'), '–');
});

test('shortDay: a day of the calendar as day and month, the year only when not this one', () => {
    const now = new Date('2026-12-20T15:39:15Z');
    assert.equal(shortDay('2026-12-20', now, en), '20 Dec');
    assert.equal(shortDay('2026-08-01', now, tr), '1 Ağu');
    assert.equal(shortDay('2025-12-19', now, en), '19 Dec 2025');
    // not a day: as it is, never an error
    assert.equal(shortDay('not-a-date', now, en), 'not-a-date');
    assert.equal(shortDay('', now, en), '–');
});

test('tilde: a path under the home folder starts with ~; Windows paths by either slash and any case', () => {
    assert.equal(tilde('/Users/me/.claude/settings.json', '/Users/me'), '~/.claude/settings.json');
    assert.equal(tilde('/Users/me', '/Users/me/'), '~');
    assert.equal(tilde('/Users/meow/x', '/Users/me'), '/Users/meow/x');
    assert.equal(tilde('/tmp/x', '/Users/me'), '/tmp/x');
    assert.equal(tilde('C:\\Users\\Me\\.claude\\settings.json', 'C:\\Users\\Me'), '~\\.claude\\settings.json');
    assert.equal(tilde('c:/users/me/AppData/x/cli.js', 'C:\\Users\\Me'), '~/AppData/x/cli.js');
    assert.equal(tilde('/Users/Me/x', '/Users/me'), '/Users/Me/x', 'case counts outside Windows');
});
