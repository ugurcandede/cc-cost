import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { h, render } from 'preact';
import type { Filters } from '../../src/core/view.ts';
import { FilterButton } from '../../src/dashboard/filters.ts';
import { textsOf } from '../../src/dashboard/i18n.ts';

// The popover on its own; the rest of its behaviour is tested through the page (app.test.ts).

const win = new Window();
afterEach(() => render(null, win.document.body as unknown as Element));

const tick = () => new Promise((r) => setTimeout(r, 0));
const $ = (sel: string) => win.document.querySelector(sel) as unknown as HTMLElement | null;

test('the popover closes on a click outside it, not on one inside it', async () => {
    const changes: Filters[] = [];
    win.document.body.innerHTML = '<p id="outside">elsewhere</p><div id="root"></div>';
    render(h(FilterButton, { t: textsOf('en'), value: {}, options: { machine: ['mac'], project: [], model: [] }, onChange: (f) => changes.push(f({})), onReset: () => {} }),
        $('#root') as unknown as Element);
    $('.filter-btn')!.click();
    await tick();
    $('[role="menuitemcheckbox"]')!.click();
    await tick();
    assert.ok($('.popover'), 'still open after a pick inside');
    assert.deepEqual(changes, [{ machine: ['mac'] }]);
    $('#outside')!.click();
    await tick();
    assert.ok(!$('.popover'));
    // closed, a click outside changes nothing; the button opens it again
    $('#outside')!.click();
    $('.filter-btn')!.click();
    await tick();
    assert.ok($('.popover'));
});

test('"Reset view" at the foot of the popover: the whole view back to its defaults, and the popover closed', async () => {
    let resets = 0;
    win.document.body.innerHTML = '<div id="root"></div>';
    for (const lang of ['en', 'tr'] as const) {
        render(h(FilterButton, { t: textsOf(lang), value: { machine: ['mac'] }, options: { machine: ['mac'], project: [], model: [] }, onChange: () => {}, onReset: () => resets++ }),
            $('#root') as unknown as Element);
        $('.filter-btn')!.click();
        await tick();
        assert.equal($('.popover-foot .reset')!.textContent, lang === 'en' ? 'Reset view' : 'Görünümü sıfırla');
        $('.popover-foot .reset')!.click();
        await tick();
        assert.ok(!$('.popover'));
    }
    assert.equal(resets, 2);
});

test.after(() => win.happyDOM.close());
