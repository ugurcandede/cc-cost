import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { View } from '../../src/dashboard/app.ts';
import { COMPACT } from '../../src/dashboard/header.ts';
import { dom, LOADED, pc, tick } from './fixture.ts';

// The header's periods through the page: five as one radio group, "More" for yesterday, the last 90 days and a range of
// the user's own.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts } = d;

const views: (View | undefined)[] = [];
const page = (over = {}) => {
    views.length = 0;
    d.page({ saveView: (v) => views.push(v), ...over });
};
const click = async (el: HTMLElement | null | undefined) => {
    el!.click();
    await tick();
};
const key = async (k: string) => {
    const el = d.win().document.activeElement as unknown as HTMLElement;
    el.dispatchEvent(new (d.win().KeyboardEvent)('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
    await tick();
};
const focused = (el: HTMLElement | null | undefined) => d.win().document.activeElement === (el as unknown);
const more = () => $('.more-btn')!;
const items = () => $$('.more-menu [role="menuitemradio"]');
const fmt = (from: string, to: string) => new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .formatRange(new Date(from + 'T00:00:00Z'), new Date(to + 'T00:00:00Z'));

test('the periods are one tab stop: the chosen one; the arrows, Home and End choose', async () => {
    page();
    const radios = () => $$('.periods [role="radio"]');
    assert.equal($('.periods')!.getAttribute('role'), 'radiogroup');
    assert.deepEqual(radios().map((b) => b.getAttribute('tabindex')), ['-1', '-1', '0', '-1', '-1']);
    radios()[2]!.focus();
    await key('ArrowRight');
    assert.equal(text('.periods [aria-checked="true"]'), 'This month');
    assert.ok(focused(radios()[3]));
    await key('End');
    await key('ArrowRight'); // wraps
    assert.equal(text('.periods [aria-checked="true"]'), 'Today');
    await key('Enter'); // left to the button
    assert.deepEqual(views.map((v) => v!.period), ['month', 'all', 'today']);
});

test('More: yesterday and the last 90 days in a menu; the one chosen names the button, pressed, and no period button is checked', async () => {
    page();
    assert.deepEqual([more().textContent, more().getAttribute('aria-pressed'), more().getAttribute('aria-haspopup'), more().getAttribute('aria-expanded')], ['More', 'false', 'menu', 'false']);
    await click(more());
    assert.equal(more().getAttribute('aria-expanded'), 'true');
    assert.equal($('.more-menu')!.getAttribute('role'), 'menu');
    assert.deepEqual(items().map((b) => [b.textContent, b.getAttribute('aria-checked')]), [['Yesterday', 'false'], ['Last 90 days', 'false'], ['Range…', 'false']]);
    assert.ok(focused(items()[0]), 'the first item has the focus');
    await key('ArrowDown');
    assert.ok(focused(items()[1]));
    await key('End');
    assert.ok(focused(items()[2]));
    await key('Home');
    assert.ok(focused(items()[0]));
    await key('Escape');
    assert.ok(!$('.more-menu'));
    assert.ok(focused(more()), 'Escape gives the focus back to the button');
    await click(more());
    await click(items()[0]);
    assert.ok(focused(more()), 'so does a choice');
    assert.deepEqual([more().textContent, more().getAttribute('aria-pressed'), more().className], ['Yesterday', 'true', 'more-btn on']);
    assert.ok(!$('.periods [aria-checked="true"]'));
    assert.equal($('.periods [role="radio"]')!.getAttribute('tabindex'), '0', 'the group still has its tab stop');
    assert.equal(text('.scope'), `${new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date('2026-12-19T00:00:00Z'))}, all accounts, 2 machines`);
    await click(more());
    assert.equal(items()[0]!.getAttribute('aria-checked'), 'true');
    assert.ok(focused(items()[0]), 'the chosen item has the focus');
    await click(items()[1]);
    assert.equal(more().textContent, 'Last 90 days');
    assert.equal(text('.scope'), `${fmt('2026-11-28', '2026-12-20')}, all accounts, 2 machines`, 'from the first record on');
    await click($$('.periods button')[0]);
    assert.equal(more().textContent, 'More');
    assert.deepEqual(views.map((v) => v!.period), ['yesterday', '90d', 'today']);
    // a click elsewhere closes the menu
    await click(more());
    await click($('h1'));
    assert.ok(!$('.more-menu'));
    page({ lang: 'tr' });
    await click(more());
    assert.deepEqual([more().textContent, ...items().map((b) => b.textContent)], ['Diğer', 'Dün', 'Son 90 gün', 'Aralık…']);
});

test('a screen narrower than COMPACT: "This month" moves into More, which it names when chosen', async () => {
    page({ room: COMPACT - 1 });
    assert.deepEqual(texts('.periods button'), ['Today', '7 days', '30 days', 'All']);
    await click(more());
    assert.deepEqual(items().map((b) => b.textContent), ['This month', 'Yesterday', 'Last 90 days', 'Range…']);
    await click(items()[0]);
    assert.deepEqual([more().textContent, more().getAttribute('aria-pressed')], ['This month', 'true']);
    assert.ok(!$('.periods [aria-checked="true"]'));
    page({ room: COMPACT });
    assert.deepEqual(texts('.periods button'), ['Today', '7 days', '30 days', 'This month', 'All']);
});

test('a range: From and To between the first and last day recorded; Apply sets it, the scope and the button follow', async () => {
    page();
    await click(more());
    await click(items()[2]);
    assert.ok(!$('.more-menu'));
    const form = $('.range-form')!;
    assert.deepEqual([form.getAttribute('role'), form.getAttribute('aria-label')], ['dialog', 'A range of days']);
    const inputs = () => $$('.range-form input') as HTMLInputElement[];
    assert.deepEqual(inputs().map((i) => [i.type, i.min, i.max, i.value]), [['date', '2026-11-28', '2026-12-20', '2026-11-28'], ['date', '2026-11-28', '2026-12-20', '2026-12-20']]);
    assert.ok(focused(inputs()[0]), 'From has the focus');
    assert.deepEqual($$('.range-form label span').map((s) => s.textContent), ['From', 'To']);
    const set = async (i: number, value: string) => {
        inputs()[i]!.value = value;
        inputs()[i]!.dispatchEvent(new (d.win().Event)('input', { bubbles: true }) as unknown as Event);
        await tick();
    };
    await set(0, '2026-12-01');
    await set(1, '2026-12-05');
    const apply = () => $$('.range-actions button')[1]! as HTMLButtonElement;
    assert.deepEqual($$('.range-actions button').map((b) => b.textContent), ['Cancel', 'Apply']);
    await click(apply());
    assert.ok(!$('.range-form'));
    assert.deepEqual(views.at(-1)!.period, { from: '2026-12-01', to: '2026-12-05' });
    assert.equal(text('.scope'), `${fmt('2026-12-01', '2026-12-05')}, all accounts, 2 machines`);
    assert.deepEqual([more().textContent, more().getAttribute('aria-pressed')], ['Dec 1 – Dec 5', 'true']);
    assert.equal(text('.receipt p'), fmt('2026-12-01', '2026-12-05'));
    // opened again: the range chosen, checked in the menu
    await click(more());
    assert.equal(items()[2]!.getAttribute('aria-checked'), 'true');
    await click(items()[2]);
    assert.deepEqual(inputs().map((i) => i.value), ['2026-12-01', '2026-12-05']);
    // To before From: said, and Apply refused; a day left empty: refused too
    await set(1, '2026-11-30');
    assert.equal(text('.range-bad'), 'The end comes before the start.');
    assert.equal($('.range-bad')!.getAttribute('role'), 'alert');
    assert.equal(apply().disabled, true);
    await set(1, '');
    assert.ok(!$('.range-bad'));
    assert.equal(apply().disabled, true);
    // days typed outside the records are taken back to them
    await set(0, '2026-01-01');
    await set(1, '2027-01-01');
    await click(apply());
    assert.deepEqual(views.at(-1)!.period, { from: '2026-11-28', to: '2026-12-20' });
    // one day: the button names it alone
    await click(more());
    await click(items()[2]);
    await set(0, '2026-12-14');
    await set(1, '2026-12-14');
    await click(apply());
    assert.equal(more().textContent, 'Dec 14');
});

test('the range form opened from All starts at the first day recorded', async () => {
    page();
    await click($$('.periods [role="radio"]')[4]);
    assert.equal(views.at(-1)!.period, 'all');
    await click(more());
    await click(items()[2]);
    assert.deepEqual(($$('.range-form input') as HTMLInputElement[]).map((i) => i.value), ['2026-11-28', '2026-12-20']);
});

test('the range form: Cancel and Escape close it and give the focus back to More, changing nothing; More closes it too', async () => {
    page();
    for (const close of [() => click($$('.range-actions button')[0]), () => key('Escape')]) {
        await click(more());
        await click(items()[2]);
        assert.ok(!!$('.range-form'));
        await close();
        assert.ok(!$('.range-form'));
        assert.ok(focused(more()));
    }
    await click(more());
    await click(items()[2]);
    await click(more());
    assert.ok(!$('.range-form') && !!$('.more-menu'));
    assert.deepEqual(views, []);
    // a key other than Escape changes nothing
    await click(items()[2]);
    await key('a');
    assert.ok(!!$('.range-form'));
    page({ lang: 'tr' });
    await click(more());
    await click(items()[2]);
    assert.deepEqual([...$$('.range-form label span'), ...$$('.range-actions button')].map((e) => e.textContent), ['Başlangıç', 'Bitiş', 'Vazgeç', 'Uygula']);
});

test('the range form starts from the period\'s days, kept to the days recorded', async () => {
    page({ loaded: { ...LOADED, snaps: [pc] } }); // records from 10 to 19 December; today is the 20th
    await click(more());
    await click(items()[2]);
    assert.deepEqual(($$('.range-form input') as HTMLInputElement[]).map((i) => [i.min, i.max, i.value]), [['2026-12-10', '2026-12-19', '2026-12-10'], ['2026-12-10', '2026-12-19', '2026-12-19']]);
});

test('without any record there is no range to offer', async () => {
    page({ loaded: { ...LOADED, snaps: [] } });
    await click(more());
    assert.deepEqual(items().map((b) => b.textContent), ['Yesterday', 'Last 90 days']);
});

test('a phone: one menu that names the period, beside the filter button; it lists every period, then the range; a pick applies it and closes it', async () => {
    page({ phone: true, narrow: true });
    assert.ok(!$('.periods'));
    assert.deepEqual($$('.controls > *').map((e) => e.className), ['more', 'filter']);
    assert.deepEqual([more().textContent, more().getAttribute('aria-haspopup')], ['30 days', 'menu']);
    // a menu button naming the period, not a toggle
    assert.equal(more().hasAttribute('aria-pressed'), false);
    await click(more());
    assert.equal($('.more-menu')!.getAttribute('aria-label'), 'Period');
    assert.deepEqual(items().map((b) => [b.textContent, b.getAttribute('aria-checked')]), [
        ['Today', 'false'], ['7 days', 'false'], ['30 days', 'true'], ['This month', 'false'], ['All', 'false'],
        ['Yesterday', 'false'], ['Last 90 days', 'false'], ['Range…', 'false'],
    ]);
    await click(items()[0]);
    assert.ok(!$('.more-menu'));
    assert.equal(more().textContent, 'Today');
    await click(more());
    await click(items()[3]);
    assert.equal(more().textContent, 'This month');
    assert.equal(more().hasAttribute('aria-pressed'), false);
    assert.deepEqual(views.map((v) => v!.period), ['today', 'month']);
    // a range: named as on a wider window
    await click(more());
    await click(items()[7]);
    ($$('.range-form input')[0] as HTMLInputElement).value = '2026-12-01';
    $$('.range-form input')[0]!.dispatchEvent(new (d.win().Event)('input', { bubbles: true }) as unknown as Event);
    await tick();
    await click($$('.range-actions button')[1]);
    assert.equal(more().textContent, 'Dec 1 – Dec 20');
    page({ phone: true, narrow: true, lang: 'tr' });
    assert.equal(more().textContent, '30 gün');
    // not a phone: the buttons and More, as always
    page({ narrow: true });
    assert.ok(!!$('.periods'));
    assert.deepEqual([more().textContent, more().getAttribute('aria-pressed')], ['More', 'false']);
});

test('a phone: the period menu by keyboard: the chosen period has the focus, the arrows move, Escape closes it and gives the focus back', async () => {
    page({ phone: true, narrow: true });
    await click(more());
    assert.ok(focused(items()[2]));
    await key('ArrowDown');
    assert.ok(focused(items()[3]));
    await key('ArrowUp');
    await key('ArrowUp');
    assert.ok(focused(items()[1]));
    await key('Escape');
    assert.ok(!$('.more-menu'));
    assert.ok(focused(more()));
    assert.deepEqual(views, []);
});
