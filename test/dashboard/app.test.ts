import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { h, render } from 'preact';
import { storedTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN, type Row, type Snapshot } from '../../src/core/types.ts';
import { App, DEFAULT_VIEW, screenOf, viewOf, type AppProps, type Pref, type View } from '../../src/dashboard/app.ts';
import { viewData } from '../../src/core/view.ts';
import type { Loaded } from '../../src/dashboard/load.ts';
import { noticeKey } from '../../src/dashboard/notices.ts';
import { SCREENS } from '../../src/dashboard/sidebar.ts';

// The shell rendered with props a test controls: the time, the zone, the saved choices.

const NOW = new Date('2026-12-20T10:30:00Z'); // 13:30 in Istanbul
const IST = 'Europe/Istanbul';

const counters = (calls: number) => Array.from({ length: T_LEN }, (_, i) => (i === T.calls ? calls : i === T.output ? calls * 100_000 : 0));
const row = (d: string, p: string, m: string, ac: string | undefined, calls = 10): Row => ({ d, p, s: `${p}-${d}`, m, ...(ac && { ac }), t: counters(calls) });
const snap = (machine: string, updated: string, rows: Row[], over: Partial<Snapshot> = {}): Snapshot =>
    ({ schema: 4, machine, updated, timezone: IST, rows, hourly: [], sessions: {}, limits: [], ...over });

const SNAPS: Snapshot[] = [
    snap('mac', '2026-12-20T09:00:00Z', [
        row('2026-12-18', 'api', 'claude-opus-5-5', 'acc-p'),
        row('2026-12-19', 'web', 'claude-haiku-5-5', 'acc-w'),
        row('2026-12-19', 'web', 'claude-haiku-5-5', 'acc-t'),
        row('2026-12-19', 'web', 'claude-haiku-5-5', 'acc-f'),
        row('2026-12-19', 'web', 'claude-haiku-5-5', 'acc-x'),
        row('2026-12-19', 'web', 'claude-haiku-5-5', 'acc-o'),
    ], { accounts: {
        'acc-p': { name: 'Personal', plan: 'max5x' },
        'acc-w': { name: 'Work', plan: 'teamPremium' },
        'acc-t': { name: 'Team own', plan: 'teamStandard', price: 30 },
        'acc-f': { name: 'Sponsored', plan: 'free' },
        'acc-x': { name: 'Other', plan: 'enterprise', price: 17.5 },
        'acc-o': { name: 'Own price', price: 40 },
    } }),
    snap('pc', '2026-12-19T08:00:00Z', [row('2026-11-01', 'cli', 'claude-fable-5-2', undefined)]),
    snap('pi', '2026-12-10T00:00:00Z', []),
    snap('box', 'never', []),
];
const LOADED: Loaded = { snaps: SNAPS, prices: storedTable(undefined), old: [], problems: [] };

let win: Window;
let saved: [Pref, string][];
let views: (View | undefined)[];
let retries: number;
beforeEach(() => {
    win = new Window();
    saved = [];
    views = [];
    retries = 0;
});
afterEach(async () => {
    render(null, win.document.body as unknown as Element);
    await win.happyDOM.close();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const BASE = (): AppProps => ({
    loaded: LOADED, http: false, folder: '/Users/me/cc-cost/', now: NOW, timezone: IST, route: 'overview', lang: 'en', collapsed: false, narrow: false, width: 0, room: 1280, themePref: 'light', systemDark: false, saveView: (v) => views.push(v),
    save: (k, v) => saved.push([k, v]), retry: () => retries++, motion: (_, update) => void update(),
});
const show = (over: Partial<AppProps> = {}) => {
    const props: AppProps = {
        loaded: LOADED, http: false, folder: '/Users/me/cc-cost/', now: NOW, timezone: IST, route: 'overview', lang: 'en', collapsed: false, narrow: false, width: 0, room: 1280, themePref: 'light', systemDark: false, saveView: (v) => views.push(v),
        save: (k, v) => saved.push([k, v]), retry: () => retries++, motion: (_, update) => void update(), ...over,
    };
    // a fresh page each time: the saved choices are read once, as the page starts
    render(null, win.document.body as unknown as Element);
    render(h(App, props), win.document.body as unknown as Element);
};
const $ = (sel: string) => win.document.querySelector(sel) as unknown as HTMLElement | null;
const $$ = (sel: string) => [...win.document.querySelectorAll(sel)] as unknown as HTMLElement[];
const text = (sel: string) => $(sel)!.textContent;
const scope = () => text('.scope');
// The dates as Intl writes them: its spacing changes between ICU versions
const days = (lang: string, from: string, to = from) => {
    const fmt = new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const d = (x: string) => new Date(x + 'T00:00:00Z');
    return from === to ? fmt.format(d(from)) : fmt.formatRange(d(from), d(to));
};
const click = async (el: HTMLElement | null) => {
    el!.click();
    await tick();
};
const byLabel = (label: string) => $(`[aria-label="${label}"]`);
const button = (name: string) => $$('button').find((b) => b.textContent === name) ?? null;

test('screenOf: the screen a hash names, the overview for any other', () => {
    for (const s of SCREENS) assert.equal(screenOf(`#${s}`), s);
    for (const hash of ['', '#', '#nope', '#overview/x']) assert.equal(screenOf(hash), 'overview');
});

test('while loading the page says so, in its language', () => {
    show({ loaded: undefined });
    assert.equal(text('.loading'), 'Loading…');
    show({ loaded: undefined, lang: 'tr' });
    assert.equal(text('.loading'), 'Yükleniyor…');
});

test('when the data files did not load: what to do, from a folder and over HTTP, and a retry', async () => {
    const failed: Loaded = { ...LOADED, snaps: [], failed: true };
    show({ loaded: failed });
    assert.equal(text('.failed h1'), 'The data files did not load.');
    assert.equal(text('.failed p'), 'If the system asked, allow the browser to read this folder, then reload. If nothing changes, run cc-cost report --serve.');
    assert.equal($('.failed')!.getAttribute('role'), 'alert');
    assert.ok(!$('.load-error'));
    assert.ok(!$('aside'));
    // the error, when there is one, inside the page
    show({ loaded: failed, error: 'TypeError: x is not a function' });
    assert.equal(text('.failed .load-error'), 'TypeError: x is not a function');
    assert.equal($$('.cc > *').length, 1);
    await click(button('Try again'));
    assert.equal(retries, 1);
    show({ loaded: failed, http: true, lang: 'tr' });
    assert.equal(text('.failed p'), 'Sayfayı yenile. Sunucu X-Content-Type-Options: nosniff gönderiyorsa .cc-cost dosyalarını text/javascript olarak sunmasını sağla.');
    assert.equal(text('.failed button'), 'Tekrar dene');
});

test('each route shows its title, marks its link and shows its screen', () => {
    const titles = ['Overview', 'Models', 'Projects', 'Sessions', 'Agents and tools', 'Machines', 'Limits and plans'];
    SCREENS.forEach((route, i) => {
        show({ route });
        assert.equal(text('h1'), titles[i]);
        assert.deepEqual($$('nav a[aria-current="page"]').map((a) => a.getAttribute('href')), [`#${route}`]);
        assert.equal($('.screen')!.dataset.screen, route);
    });
    assert.deepEqual($$('nav a').map((a) => a.getAttribute('href')), SCREENS.map((s) => `#${s}`));
    show({ route: 'limits', lang: 'tr' });
    assert.equal(text('h1'), 'Limitler ve planlar');
    assert.deepEqual($$('nav a').map((a) => a.textContent), ['Genel bakış', 'Modeller', 'Projeler', 'Oturumlar', 'Ajanlar ve araçlar', 'Makineler', 'Limitler ve planlar']);
});

test('the theme: the saved one, light, dark or the system\'s; three buttons, one tab stop, the arrows choose; each choice saved', async () => {
    show({ themePref: 'dark' });
    assert.equal($('.cc')!.className, 'cc dark');
    const radios = () => $$('.themes [role="radio"]');
    assert.equal($('.themes')!.getAttribute('aria-label'), 'Theme');
    assert.deepEqual(radios().map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-checked'), b.getAttribute('tabindex')]),
        [['Light', 'false', '-1'], ['Dark', 'true', '0'], ['System', 'false', '-1']]);
    await click(radios()[0]!);
    assert.equal($('.cc')!.className, 'cc');
    radios()[0]!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await tick();
    assert.deepEqual(saved, [['theme', 'light'], ['theme', 'system']]);
    assert.ok(win.document.activeElement === (radios()[2] as unknown));
    // the system's: dark when the system is
    assert.equal($('.cc')!.className, 'cc');
    show({ themePref: 'system', systemDark: true });
    assert.equal($('.cc')!.className, 'cc dark');
    show({ themePref: 'system', systemDark: true, lang: 'tr' });
    assert.deepEqual(radios().map((b) => b.getAttribute('aria-label')), ['Açık', 'Koyu', 'Sistem']);
    assert.equal($('.themes')!.getAttribute('aria-label'), 'Tema');
});

test('the collapsed sidebar: the theme as one button with the choice\'s icon, cycling system, light, dark; the language as one button', async () => {
    show({ collapsed: true, themePref: 'system' });
    const theme = () => $('.view-row > .icon-btn')!;
    assert.equal(theme().getAttribute('aria-label'), 'Theme: System');
    await click(theme());
    assert.equal(theme().getAttribute('aria-label'), 'Theme: Light');
    await click(theme());
    assert.equal(theme().getAttribute('aria-label'), 'Theme: Dark');
    assert.equal($('.cc')!.className, 'cc dark');
    await click(theme());
    assert.deepEqual(saved, [['theme', 'light'], ['theme', 'dark'], ['theme', 'system']]);
    assert.ok(!$('.themes'));
    const lang = byLabel('Language: English')!;
    assert.deepEqual([lang.className, lang.textContent], ['icon-btn', '']);
    await click(lang);
    assert.equal($$('.lang-menu [role="menuitemradio"]').length, 2);
});

test('the language menu shows each language by name and code, keys move in it, and the choice is saved', async () => {
    show();
    const menuButton = byLabel('Language: English')!;
    assert.equal(menuButton.textContent, 'English');
    assert.equal(menuButton.getAttribute('aria-expanded'), 'false');
    await click(menuButton);
    assert.equal(menuButton.getAttribute('aria-expanded'), 'true');
    const items = () => $$('.lang-menu [role="menuitemradio"]');
    assert.deepEqual(items().map((b) => [b.textContent, b.getAttribute('aria-checked')]), [['EnglishEN', 'true'], ['TürkçeTR', 'false']]);
    assert.ok(win.document.activeElement === (items()[0] as unknown), 'the chosen language has the focus');
    const key = async (k: string) => {
        (win.document.activeElement as unknown as HTMLElement).dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
        await tick();
    };
    await key('ArrowDown');
    assert.ok(win.document.activeElement === (items()[1] as unknown));
    await key('Home');
    assert.ok(win.document.activeElement === (items()[0] as unknown));
    await key('Escape');
    assert.ok(!$('.lang-menu'));
    assert.ok(win.document.activeElement === (menuButton as unknown), 'the focus back on the button');
    await click(menuButton);
    await click($('h1'));
    assert.ok(!$('.lang-menu'), 'a click elsewhere closes it');
    await click(menuButton);
    await click(items()[1]!);
    assert.ok(!$('[role="menu"][aria-label="Dil"]'));
    assert.equal(byLabel('Dil: Türkçe')!.textContent, 'Türkçe');
    assert.equal(text('h1'), 'Genel bakış');
    assert.equal($('.cc')!.getAttribute('lang'), 'tr');
    assert.deepEqual(saved, [['lang', 'tr']]);
});

test('the sidebar collapses to icons and opens again; the state is saved and restored', async () => {
    show();
    assert.equal($('aside')!.className, 'side');
    await click(byLabel('Collapse the sidebar'));
    assert.equal($('aside')!.className, 'side collapsed');
    assert.ok(!$('.brand'));
    assert.deepEqual($$('nav a').map((a) => a.textContent), ['', '', '', '', '', '', '']);
    // two letters each, never the same: "Other" and "Own price" are no longer both an O
    assert.deepEqual($$('.acct').map((b) => b.textContent), ['AA', 'Un', 'Ot', 'OP', 'Pe', 'Sp', 'TO', 'Wo']);
    assert.ok(!$('.data-card') && !$('.links-row'));
    assert.equal(byLabel('Expand the sidebar')!.getAttribute('aria-expanded'), 'false');
    await click(byLabel('Expand the sidebar'));
    assert.equal(text('.brand'), 'cc-cost');
    assert.deepEqual(saved, [['side', 'collapsed'], ['side', 'open']]);
    show({ collapsed: true });
    assert.equal($('aside')!.className, 'side collapsed');
});

test('a narrow window: the sidebar is icons and opens over the screen; closed again by its button or a screen picked; nothing saved', async () => {
    const props: AppProps = { ...BASE(), narrow: true };
    const draw = (over: Partial<AppProps> = {}) => render(h(App, { ...props, ...over }), win.document.body as unknown as Element);
    render(null, win.document.body as unknown as Element);
    draw();
    assert.equal($('aside')!.className, 'side collapsed');
    await click(byLabel('Expand the sidebar'));
    assert.equal($('aside')!.className, 'side overlay');
    assert.equal(text('.brand'), 'cc-cost');
    // closed: over the page in the rail's layout while it narrows, until its own animation ends (not one inside it, nor its
    // opening's); then the rail or the strip, which fades in (reveal, style.css)
    const ended = async (el: Element) => {
        el.dispatchEvent(new win.Event('animationend', { bubbles: true }) as unknown as Event);
        await tick();
    };
    await ended($('aside')!);
    assert.equal($('aside')!.className, 'side overlay');
    await click(byLabel('Collapse the sidebar'));
    assert.equal($('aside')!.className, 'side collapsed overlay closing');
    await ended($('.side-nav a')!);
    assert.equal($('aside')!.className, 'side collapsed overlay closing');
    await ended($('aside')!);
    assert.equal($('aside')!.className, 'side collapsed reveal');
    // a screen picked closes it too; an end that never comes: 260 ms
    await click(byLabel('Expand the sidebar'));
    draw({ route: 'models' });
    await tick();
    assert.equal($('aside')!.className, 'side collapsed overlay closing');
    // the 260 ms timer, however late a busy machine runs it
    for (let i = 0; i < 150 && $('aside')!.className !== 'side collapsed reveal'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal($('aside')!.className, 'side collapsed reveal', 'a screen picked closes it');
    // back on the screen it was opened on, it stays closed
    draw({ route: 'overview' });
    await tick();
    assert.equal($('aside')!.className, 'side collapsed reveal', 'the screen it was opened on is forgotten');
    draw({ route: 'models' });
    await tick();
    assert.deepEqual(saved, []);
    // wide again: the saved choice, open
    draw({ route: 'models', narrow: false });
    await tick();
    assert.equal($('aside')!.className, 'side');
});

const ABOUT = {
    version: '3.0.0', repo: 'https://github.com/ugurcandede/cc-cost', npm: 'https://www.npmjs.com/package/@ugurcandede/cc-cost',
    home: 'https://ugurcandede.github.io/apps/tools/cc-cost/', author: 'https://ugurcandede.github.io', authorName: 'Ugurcan Dede',
    profile: 'https://github.com/ugurcandede', handle: '@ugurcandede',
};

test('the credit at the bottom of every screen: the logo, name and version; the repository, the package, the author\'s site and profile, each in a new tab; the thanks and the trademark note', () => {
    const EN = ['cc-cost 3.0.0', '@ugurcandede', 'Built with ❤️ for the Claude Community', 'Not affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic, PBC.'];
    for (const route of SCREENS) {
        show({ about: ABOUT, route });
        assert.deepEqual($$('.main > .credit > p').map((p) => p.textContent), EN, route);
    }
    assert.deepEqual($$('.credit > p').map((p) => p.className), ['ft-name', 'ft-links', 'ft-love', 'ft-legal']);
    assert.equal(!!$('.ft-name > svg'), true);
    assert.equal($('.ft-name > svg')!.getAttribute('width'), '24');
    assert.deepEqual($$('.credit a').map((a) => [a.getAttribute('href'), a.getAttribute('aria-label'), a.textContent, a.getAttribute('target'), a.getAttribute('rel')]), [
        [ABOUT.home, null, 'cc-cost', '_blank', 'noopener noreferrer'],
        [ABOUT.repo, 'cc-cost on GitHub', '', '_blank', 'noopener noreferrer'],
        [ABOUT.npm, 'cc-cost on npm', '', '_blank', 'noopener noreferrer'],
        [ABOUT.author, 'Ugurcan Dede\'s website', '', '_blank', 'noopener noreferrer'],
        [ABOUT.profile, null, '@ugurcandede', '_blank', 'noopener noreferrer'],
    ]);
    assert.deepEqual($$('.ft-icon').map((a) => [a.getAttribute('title'), !!a.querySelector('svg')]),
        [['cc-cost on GitHub', true], ['cc-cost on npm', true], ['Ugurcan Dede\'s website', true]]);
    show({ about: ABOUT, lang: 'tr' });
    assert.deepEqual($$('.credit > p').map((p) => p.textContent), ['cc-cost 3.0.0', '@ugurcandede', 'Claude topluluğu için ❤️ ile yapıldı',
        'Anthropic ile bağlantılı değildir, Anthropic tarafından onaylanmamıştır. "Claude", Anthropic, PBC\'nin ticari markasıdır.']);
    assert.deepEqual($$('.ft-icon').map((a) => a.getAttribute('aria-label')), ['GitHub\'da cc-cost', 'npm\'de cc-cost', 'Web sitesi: Ugurcan Dede']);
    assert.ok(!$('aside .credit'));
    // a page built without the links: the thanks and the note only, no link
    show();
    assert.deepEqual($$('.credit > p').map((p) => p.className), ['ft-love', 'ft-legal']);
    assert.equal($$('.credit a').length, 0);
});

test('one account: an "i" by the Accounts heading, its tooltip saying the others show up too and where plans are set: shown on hover, focus and tap, hidden on leaving, blur and Escape; none with two or more, nor in the rail', async () => {
    const one: Loaded = { ...LOADED, snaps: [snap('mac', '2026-12-20T09:00:00Z', [row('2026-12-18', 'api', 'claude-opus-5-5', 'acc-p')], { accounts: { 'acc-p': { name: 'Personal', plan: 'max5x' } } })] };
    const fire = async (type: string) => {
        $('.info-btn')!.dispatchEvent(type === 'Escape'
            ? new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event
            : new win.Event(type, { bubbles: false }) as unknown as Event);
        await tick();
    };
    const shown = () => !$('#acct-hint')!.hasAttribute('hidden');
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // the document's pointerdown listeners added (+) and removed (-), from the start
    const listening: string[] = [];
    const doc = win.document as unknown as Document;
    const [add, remove] = [doc.addEventListener, doc.removeEventListener];
    doc.addEventListener = function (type: string, ...rest: unknown[]) {
        if (type === 'pointerdown') listening.push('+');
        return (add as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof doc.addEventListener;
    doc.removeEventListener = function (type: string, ...rest: unknown[]) {
        if (type === 'pointerdown') listening.push('-');
        return (remove as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof doc.removeEventListener;
    show({ loaded: one });
    assert.equal(!!$('.acct-hint'), false, 'no line under the accounts');
    assert.equal($('.side-accounts h2 .info-btn')!.getAttribute('aria-label'), 'About accounts');
    assert.equal($('.info-btn')!.getAttribute('type'), 'button');
    assert.equal($('.info-btn')!.getAttribute('aria-describedby'), 'acct-hint');
    assert.equal($('#acct-hint')!.getAttribute('role'), 'tooltip');
    assert.equal(text('#acct-hint'), 'Another Claude account shows up here once a machine syncs its folder; folders and plans are set in cc-cost config.');
    assert.equal(text('#acct-hint code'), 'cc-cost config');
    assert.equal(shown(), false);
    for (const [on, off] of [['mouseenter', 'mouseleave'], ['focus', 'blur'], ['click', 'Escape']]) {
        await fire(on!);
        assert.equal(shown(), true, on);
        assert.match($('#acct-hint')!.getAttribute('style')!, /left: \d+px; top: \d+px/);
        await fire(off!);
        // the pointer gone: a moment later
        if (off === 'mouseleave') {
            assert.equal(shown(), true, 'still, just after leaving');
            await wait(350);
        }
        assert.equal(shown(), false, off);
    }
    // the pointer crossing from the icon onto the tooltip keeps it; leaving the tooltip hides it a moment later
    const hover = async (el: Element, type: string) => {
        el.dispatchEvent(new win.Event(type, { bubbles: false }) as unknown as Event);
        await tick();
    };
    await fire('mouseenter');
    await fire('mouseleave');
    await hover($('#acct-hint')!, 'mouseenter');
    await wait(350);
    assert.equal(shown(), true, 'on the tooltip');
    await hover($('#acct-hint')!, 'mouseleave');
    await fire('mouseenter');
    await wait(350);
    assert.equal(shown(), true, 'back on the icon');
    await hover($('#acct-hint')!, 'mouseleave');
    await wait(350);
    assert.equal(shown(), false, 'the pointer gone from the tooltip');
    // a key other than Escape leaves it shown
    await fire('focus');
    $('.info-btn')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'a', bubbles: true }) as unknown as Event);
    await tick();
    assert.equal(shown(), true);
    // a press anywhere else hides it (a tap elsewhere on a phone does not blur the button); one on the icon or the
    // tooltip does not; the document is listened to only while it shows (Preact runs effects a while after drawing:
    // waited for)
    const press = async (el: Element) => {
        el.dispatchEvent(new win.Event('pointerdown', { bubbles: true }) as unknown as Event);
        await tick();
    };
    const until = async (ok: () => boolean) => {
        for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    };
    await until(() => listening.at(-1) === '+');
    const base = listening.length;
    const seen = () => listening.slice(base);
    await fire('blur');
    await until(() => seen().length === 1);
    await press($('.side-nav a')!);
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(seen(), ['-'], 'hidden: no longer listened to');
    await fire('click');
    await until(() => seen().length === 2);
    await press($('.info-btn')!);
    await press($('#acct-hint code')!);
    assert.equal(shown(), true, 'a press on the icon or the tooltip');
    await press($('.side-nav a')!);
    assert.equal(shown(), false, 'a press elsewhere');
    await until(() => seen().length === 3);
    await fire('click');
    await until(() => seen().length === 4);
    show();
    await until(() => seen().length === 5);
    assert.deepEqual(seen(), ['-', '+', '-', '+', '-'], 'removed when hidden and when it goes');
    doc.addEventListener = add;
    doc.removeEventListener = remove;
    show({ loaded: one, lang: 'tr' });
    assert.equal($('.info-btn')!.getAttribute('aria-label'), 'Hesaplar hakkında');
    assert.equal(text('#acct-hint'), 'Başka bir Claude hesabı, bir makine onun klasörünü senkronlayınca burada görünür; klasörler ve planlar cc-cost config ile ayarlanır.');
    show({ loaded: one, collapsed: true });
    assert.equal(!!$('.info-btn'), false, 'not in the rail');
    show();
    assert.equal(!!$('.info-btn') || !!$('#acct-hint'), false, 'two accounts or more');
});

test('accounts: all of them first, each with its plan, price and multiple (a dot in every language, as the terminal writes it); a Team seat is beta unless it has a price of its own, as cc-cost accounts marks it', () => {
    show({ lang: 'tr' });
    const lines = $$('.acct').map((b) => [b.querySelector('.acct-name')!.textContent, b.querySelector('.acct-plan')!.textContent, b.querySelector('.acct-mult')!.textContent]);
    assert.deepEqual(lines, [
        ['Tüm hesaplar', '7 hesap, $312.50 / aybeta', '2.1×'],
        [UNKNOWN, 'plan yok', '–'],
        ['Other', 'enterprise, $17.50 / ay', '0.9×'],
        ['Own price', '–, $40 / ay', '0.4×'],
        ['Personal', 'Max 5x, $100 / ay', '6.0×'],
        ['Sponsored', 'Sponsorlu / ücretsiz', '–'],
        ['Team own', 'Team Standard, $30 / ay', '0.5×'],
        ['Work', 'Team Premium, $125 / aybeta', '0.1×'],
    ]);
    assert.equal($$('.beta')[0]!.getAttribute('title'), 'Team fiyatları üçüncü taraf kaynaklardan, koltuk türü tahmin; claude.com/pricing sayfasından kontrol et');
    assert.match($$('.acct')[4]!.getAttribute('aria-label')!, /^Personal, Max 5x, \$100 \/ ay, 6\.0×, \$\d+\.\d\d · \d+\.\d%$/);
    // the receipt, like the terminal's plan report, marks every Team plan, its own price or not
    assert.match($$('.receipt .small')[0]!.textContent!, /Team Standardbeta \$30/);
    show();
    assert.equal(text('.acct-mult'), '2.1×');
});

test('picking an account narrows the scope; picking it again, or all accounts, goes back', async () => {
    show();
    const pressed = () => $$('.acct').map((b) => b.getAttribute('aria-pressed'));
    assert.deepEqual(pressed().slice(0, 5), ['true', 'false', 'false', 'false', 'false']);
    await click($$('.acct')[4]!);
    assert.deepEqual(pressed().slice(0, 5), ['false', 'false', 'false', 'false', 'true']);
    assert.equal(scope(), `${days('en', '2026-12-18', '2026-12-20')}, Personal, 4 machines`);
    await click($$('.acct')[4]!);
    assert.equal(pressed()[0], 'true');
    await click($$('.acct')[1]!);
    assert.equal(scope(), `${days('en', '2026-11-21', '2026-12-20')}, (unknown), 4 machines`);
    await click($$('.acct')[0]!);
    assert.equal(scope(), `${days('en', '2026-11-21', '2026-12-20')}, all accounts, 4 machines`);
});

test('an account the headers do not describe is named by its id', async () => {
    show({ loaded: { ...LOADED, snaps: [snap('mac', '2026-12-20T09:00:00Z', [row('2026-12-19', 'api', 'claude-opus-5-5', 'acc-z')])] } });
    await click($$('.acct')[1]!);
    assert.equal(scope(), `${days('en', '2026-12-19', '2026-12-20')}, acc-z, 1 machine`);
});

test('counts read right at 1 and 2, in both languages', () => {
    const one = [snap('mac', '2026-12-20T09:00:00Z', [row('2026-12-19', 'api', 'claude-opus-5-5', 'acc-p')], { accounts: { 'acc-p': { name: 'P', plan: 'pro' } } })];
    const two = [...one, snap('pc', '2026-12-20T09:00:00Z', [row('2026-12-19', 'api', 'claude-opus-5-5', 'acc-w')], { accounts: { 'acc-w': { name: 'W', plan: 'pro' } } })];
    const shown = (snaps: Snapshot[], lang: 'en' | 'tr') => {
        show({ loaded: { ...LOADED, snaps }, lang });
        return [scope().split(', ').pop(), text('.acct-plan')];
    };
    assert.deepEqual(shown(one, 'en'), ['1 machine', '1 account, $20 / mo']);
    assert.deepEqual(shown(two, 'en'), ['2 machines', '2 accounts, $40 / mo']);
    assert.deepEqual(shown(one, 'tr'), ['1 makine', '1 hesap, $20 / ay']);
    assert.deepEqual(shown(two, 'tr'), ['2 makine', '2 hesap, $40 / ay']);
});

test('rows from before accounts take the plan their machine\'s header names, as the CLI does on that machine', () => {
    show({ loaded: { ...LOADED, snaps: [snap('pc', '2026-12-20T09:00:00Z', [row('2026-12-19', 'cli', 'claude-fable-5-2', undefined)], { plan: 'pro' })] } });
    assert.deepEqual($$('.acct-plan').map((p) => p.textContent), ['1 account, $20 / mo', 'Pro, $20 / mo']);
});

test('the period selector: five periods, the chosen one checked, the scope follows', async () => {
    show();
    const periods = () => $$('.periods button').map((b) => [b.textContent, b.getAttribute('aria-checked')]);
    assert.deepEqual(periods(), [['Today', 'false'], ['7 days', 'false'], ['30 days', 'true'], ['This month', 'false'], ['All', 'false']]);
    await click(button('Today'));
    assert.equal(scope(), `${days('en', '2026-12-20')}, all accounts, 4 machines`);
    await click(button('7 days'));
    assert.equal(scope(), `${days('en', '2026-12-14', '2026-12-20')}, all accounts, 4 machines`);
    await click(button('All'));
    assert.equal(scope(), `${days('en', '2026-11-01', '2026-12-20')}, all accounts, 4 machines`);
    assert.equal($('.scope')!.getAttribute('title'), text('.scope'));
    show({ lang: 'tr' });
    assert.deepEqual(periods().map(([label]) => label), ['Bugün', '7 gün', '30 gün', 'Bu ay', 'Tümü']);
    assert.equal(scope(), `${days('tr', '2026-11-21', '2026-12-20')}, tüm hesaplar, 4 makine`);
    assert.equal($('.periods')!.getAttribute('aria-label'), 'Dönem');
});

test('with no data the scope has the period\'s dates, or none for all', async () => {
    show({ loaded: { ...LOADED, snaps: [] } });
    assert.equal(scope(), `${days('en', '2026-11-21', '2026-12-20')}, all accounts, 0 machines`);
    await click(button('All'));
    assert.equal(scope(), 'all accounts, 0 machines');
});

test('filters: every value to pick, chips for the chosen ones, each removable, all cleared at once', async () => {
    show();
    const filter = () => $('.filter-btn')!;
    assert.equal(filter().getAttribute('aria-label'), 'Add a filter: machine, project, model');
    assert.ok(!$('.popover'));
    await click(filter());
    assert.equal(filter().getAttribute('aria-expanded'), 'true');
    assert.deepEqual($$('[role="group"]').filter((g) => g.closest('.groups')).map((g) => [g.getAttribute('aria-label'),
        [...g.querySelectorAll('button')].map((b) => b.textContent)]), [
        ['Machine', ['mac', 'pc', 'pi', 'box']],
        ['Project', ['api', 'cli', 'web']],
        ['Model', ['claude-fable-5-2', 'claude-haiku-5-5', 'claude-opus-5-5']],
    ]);
    assert.ok(!$('.chips'));
    await click(button('api'));
    await click(button('mac'));
    assert.equal(filter().getAttribute('aria-label'), 'Filters: Machine mac, Project api');
    assert.equal(text('.count'), '2');
    assert.equal(filter().className, 'filter-btn on');
    assert.deepEqual($$('.chip').map((c) => c.textContent), ['Machine: mac', 'Project: api']);
    assert.equal(button('api')!.getAttribute('aria-checked'), 'true');
    assert.equal(scope(), `${days('en', '2026-12-18', '2026-12-20')}, all accounts, 1 machine, filter: mac, api`);
    await click(byLabel('Remove the Machine filter: mac'));
    assert.deepEqual($$('.chip').map((c) => c.textContent), ['Project: api']);
    await click(button('api'));
    assert.ok(!$('.chips'));
    await click(button('web'));
    // a click outside the popover, in the sidebar, closes it
    await click($$('.acct')[4]!);
    assert.ok(!$('.popover'));
    await click(filter());
    await click(byLabel('Clear the filters'));
    assert.ok(!$('.chips'));
    assert.equal(scope(), `${days('en', '2026-12-18', '2026-12-20')}, Personal, 4 machines`);
    win.document.querySelector('.filter')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    assert.ok($('.popover'));
    win.document.querySelector('.filter')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    assert.ok(!$('.popover'));
});

test('filter texts in Turkish', async () => {
    show({ lang: 'tr' });
    assert.equal($('.filter-btn')!.getAttribute('aria-label'), 'Filtre ekle: makine, proje, model');
    await click($('.filter-btn'));
    await click(button('api'));
    assert.equal($('.filter-btn')!.getAttribute('aria-label'), 'Filtreler: Proje api');
    assert.ok(byLabel('Proje filtresini kaldır: api'));
    assert.ok(byLabel('Filtreleri temizle'));
    assert.equal(scope(), `${days('tr', '2026-12-18', '2026-12-20')}, tüm hesaplar, 4 makine, filtre: api`);
});

const NOTICED: Loaded = {
    ...LOADED,
    problems: [
        { file: 'machines/a/2026-11.cc-cost', kind: 'missing' },
        { file: 'machines/b.cc-cost', kind: 'damaged' },
        { file: 'machines/c.cc-cost', kind: 'path' },
        { file: 'machines/d/2026-12.cc-cost', kind: 'shape' },
    ],
    old: ['legacy'],
    badOverrides: true,
};

test('notices name every file left out, every 2.0 machine and unreadable own prices; over HTTP, the nosniff hint', () => {
    show({ loaded: NOTICED });
    const en = [
        'machines/a/2026-11.cc-cost did not load, so it is left out.',
        'machines/b.cc-cost is damaged, so it is left out.',
        'machines/c.cc-cost holds another file\'s data, so it is left out.',
        'machines/d/2026-12.cc-cost is not shaped as cc-cost writes it, so it is left out.',
        'legacy is still in the cc-cost 2.0 form. Run cc-cost 3 on it once to show it here.',
        'Your own prices in pricing.cc-cost cannot be read, so they are not applied. Fix the file, or remove it.',
    ];
    assert.deepEqual($$('.notices li').map((li) => li.textContent), en);
    assert.equal($('.notices')!.getAttribute('role'), 'status');
    show({ loaded: NOTICED, http: true });
    assert.deepEqual($$('.notices li').map((li) => li.textContent), [...en,
        'If the server sends X-Content-Type-Options: nosniff, have it serve .cc-cost files as text/javascript.']);
    show({ loaded: NOTICED, http: true, lang: 'tr' });
    assert.deepEqual($$('.notices li').map((li) => li.textContent), [
        'machines/a/2026-11.cc-cost yüklenemedi, dışarıda bırakıldı.',
        'machines/b.cc-cost bozuk, dışarıda bırakıldı.',
        'machines/c.cc-cost başka bir dosyanın verisini taşıyor, dışarıda bırakıldı.',
        'machines/d/2026-12.cc-cost cc-cost\'un yazdığı biçimde değil, dışarıda bırakıldı.',
        'legacy hâlâ cc-cost 2.0 biçiminde. Burada görünmesi için o makinede cc-cost 3\'ü bir kez çalıştır.',
        'pricing.cc-cost içindeki kendi fiyatların okunamıyor, bu yüzden uygulanmıyor. Dosyayı düzelt ya da sil.',
        'Sunucu X-Content-Type-Options: nosniff gönderiyorsa .cc-cost dosyalarını text/javascript olarak sunmasını sağla.',
    ]);
});

test('no notices, no list; a damaged file over HTTP needs no nosniff hint', () => {
    show({ http: true });
    assert.ok(!$('.notices'));
    show({ http: true, loaded: { ...LOADED, problems: [{ file: 'machines/b.cc-cost', kind: 'damaged' }] } });
    assert.deepEqual($$('.notices li').map((li) => li.textContent), ['machines/b.cc-cost is damaged, so it is left out.']);
});

test('the notices hidden by their button: a fade, the focus on the heading, remembered for that set of notices (shown again once it changes); under reduced motion at once; a browser that keeps nothing still hides them for this view', async () => {
    const one: Loaded = { ...LOADED, problems: [{ file: 'machines/b.cc-cost', kind: 'damaged' }] };
    const until = async (ok: () => boolean) => {
        for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    };
    show({ loaded: one });
    const close = $('.notices .notices-close')!;
    assert.deepEqual([close.getAttribute('type'), close.getAttribute('aria-label')], ['button', 'Hide these notices']);
    assert.equal($('.head h1')!.getAttribute('tabindex'), '-1');
    close.click();
    await tick();
    assert.equal($('.notices')!.className, 'notices hiding', 'fading');
    await until(() => !$('.notices'));
    assert.ok(!$('.notices'));
    assert.ok(win.document.activeElement === win.document.querySelector('.head h1'));
    assert.deepEqual(saved, [['notices', noticeKey(one, false)]]);
    const key = saved[0]![1];
    // the page opened again with the same notices: hidden; another set (a new machine in the old form): shown
    show({ loaded: one, hiddenNotices: key });
    assert.ok(!$('.notices'));
    show({ loaded: { ...one, old: ['legacy'] }, hiddenNotices: key });
    assert.equal($$('.notices li').length, 2);
    // the key is the notices', not their language's
    show({ loaded: one, hiddenNotices: key, lang: 'tr' });
    assert.ok(!$('.notices'));
    show({ loaded: { ...one, old: ['legacy'] }, lang: 'tr' });
    assert.equal($('.notices-close')!.getAttribute('aria-label'), 'Bu uyarıları gizle');
    // under reduced motion, gone at once; a browser that keeps nothing: still gone as this view is drawn again
    const media = win.matchMedia.bind(win);
    win.matchMedia = ((q: string) => (q === '(prefers-reduced-motion: reduce)' ? { matches: true } : media(q))) as typeof win.matchMedia;
    const props: AppProps = { ...BASE(), loaded: one, save: () => {} };
    render(null, win.document.body as unknown as Element);
    render(h(App, props), win.document.body as unknown as Element);
    $('.notices-close')!.click();
    await tick();
    assert.ok(!$('.notices'), 'at once');
    render(h(App, { ...props }), win.document.body as unknown as Element);
    await tick();
    assert.ok(!$('.notices'), 'kept for this view');
    win.matchMedia = media;
});

test('a saved view: what the data still has is shown; a filter value, an account or a period it does not know is dropped, a range kept to the days recorded', () => {
    const data = viewData(LOADED.snaps, LOADED.prices);
    assert.deepEqual(viewOf(undefined, data), DEFAULT_VIEW);
    assert.deepEqual(viewOf({ v: 1, period: '7d', filters: { machine: ['mac', 'gone'], project: ['web'], model: ['claude-x'] }, account: 'acc-p', split: 'project', sessionSort: 'recent' }, data),
        { period: '7d', filters: { machine: ['mac'], project: ['web'] }, split: 'project', sessionSort: 'recent' });
    assert.deepEqual(viewOf({ filters: { account: 'acc-p' } }, data).filters, { account: 'acc-p' });
    assert.deepEqual(viewOf({ filters: { account: 'acc-gone', machine: 'mac' } }, data).filters, {});
    assert.deepEqual(viewOf({ period: 'week', split: 'colour', sessionSort: 'name' }, data), DEFAULT_VIEW);
    assert.deepEqual(viewOf({ period: { from: '2026-01-01', to: '2026-12-31' } }, data).period, { from: '2026-11-01', to: '2026-12-19' });
    assert.deepEqual(viewOf({ period: { from: '2026-12-01', to: '2026-12-05' } }, data).period, { from: '2026-12-01', to: '2026-12-05' });
    for (const period of [{ from: '2027-01-01', to: '2027-02-01' }, { from: '2026-12-05', to: '2026-12-01' }, { from: 'x', to: '2026-12-01' }, { from: '2026-12-01' }, null])
        assert.equal(viewOf({ period }, data).period, '30d', JSON.stringify(period));
    assert.equal(viewOf({ period: { from: '2026-12-01', to: '2026-12-05' } }, viewData([], LOADED.prices)).period, '30d', 'no records: no range');
});

test('every choice of the view is saved as it is made: the period, a filter, the account, the split; "Reset view" forgets it', async () => {
    show();
    await click(button('7 days'));
    await click($$('.acct')[4]!);
    await click($('.filter-btn'));
    await click(button('api'));
    await click($$('.splits [role="radio"]')[2]!);
    assert.deepEqual(views.at(-1), { period: '7d', filters: { account: 'acc-p', project: ['api'] }, split: 'project', sessionSort: 'cost' });
    assert.equal(views.length, 4);
    assert.equal($('.legend')!.getAttribute('aria-label'), 'Projects');
    await click($('.filter-btn'));
    await click($('.popover-foot .reset'));
    assert.equal(views.at(-1), undefined);
    assert.equal($('.legend')!.getAttribute('aria-label'), 'Models');
    assert.equal(text('.splits [aria-checked="true"]'), 'Model');
    assert.equal(text('.periods [aria-checked="true"]'), '30 days');
    // a saved view is shown as it was left
    show({ initial: { v: 1, period: 'all', filters: { account: 'acc-w' }, split: 'machine', sessionSort: 'context' } });
    assert.equal(text('.periods [aria-checked="true"]'), 'All');
    assert.equal(text('.splits [aria-checked="true"]'), 'Machine');
    assert.equal($$('.acct').find((b) => b.getAttribute('aria-pressed') === 'true')!.querySelector('.acct-name')!.textContent, 'Work');
});

test('each change goes through the page\'s motion as its kind: the view\'s in place, the theme; the docked sidebar\'s fold (a slide in style.css), the language and the narrow sidebar without one', async () => {
    const kinds: string[] = [];
    const motion: AppProps['motion'] = (kind, update) => {
        kinds.push(kind);
        void update();
    };
    show({ motion });
    await click(button('7 days'));
    await click($$('.acct')[4]!);
    await click($('.filter-btn'));
    await click(button('api'));
    await click($$('.splits [role="radio"]')[2]!);
    await click($('.filter-btn'));
    await click($('.popover-foot .reset'));
    assert.deepEqual(kinds.splice(0), ['change', 'change', 'change', 'change', 'change']);
    await click($('.themes [aria-label="Dark"]'));
    await click(byLabel('Collapse the sidebar'));
    await click(byLabel('Language: English'));
    await click($$('.lang-menu [role="menuitemradio"]')[1]!);
    assert.deepEqual(kinds.splice(0), ['theme']);
    assert.deepEqual([$('.cc')!.className, $('aside')!.className, $('.cc')!.getAttribute('lang')], ['cc dark', 'side collapsed', 'tr']);
    show({ motion, route: 'sessions' });
    await click($$('.sorts button')[1]!);
    assert.deepEqual(kinds.splice(0), ['change']);
    show({ motion, narrow: true });
    await click(byLabel('Expand the sidebar'));
    assert.equal($('aside')!.className, 'side overlay');
    assert.deepEqual(kinds, []);
});

test('changes made before a transition\'s update runs build on each other in order: the view ends as the last left it, nothing lost', async () => {
    const queued: (() => void | Promise<void>)[] = [];
    show({ motion: (_, update) => void queued.push(update) });
    await click(button('7 days'));
    await click($$('.acct')[4]!);
    await click($$('.splits [role="radio"]')[2]!);
    assert.deepEqual([views.length, text('.periods [aria-checked="true"]')], [0, '30 days'], 'nothing changes before the updates run');
    for (const update of queued.splice(0)) await update();
    assert.deepEqual(views, [
        { period: '7d', filters: {}, split: 'model', sessionSort: 'cost' },
        { period: '7d', filters: { account: 'acc-p' }, split: 'model', sessionSort: 'cost' },
        { period: '7d', filters: { account: 'acc-p' }, split: 'project', sessionSort: 'cost' },
    ]);
    assert.equal(text('.periods [aria-checked="true"]'), '7 days');
    assert.equal(text('.splits [aria-checked="true"]'), 'Project');
});

test('filter and account picks made before a transition\'s update runs each apply to the filters as they are by then: none lost, a second pick of an account undoes the first', async () => {
    const queued: (() => void | Promise<void>)[] = [];
    show({ motion: (_, update) => void queued.push(update) });
    await click($('.filter-btn'));
    await click(button('api'));
    await click(button('web'));
    await click($$('.acct')[4]!);
    await click($$('.acct')[4]!);
    await click($$('.acct')[5]!);
    for (const update of queued.splice(0)) await update();
    assert.deepEqual(views.at(-1)!.filters, { project: ['api', 'web'], account: 'acc-f' });
    assert.deepEqual(views.map((v) => v!.filters.account), [undefined, undefined, 'acc-p', undefined, 'acc-f']);
});

test('Escape closes the filters, the menus, the range form and the accounts hint wherever focus is (Safari leaves a clicked button unfocused); opening puts the keyboard inside, closing back on the button', async () => {
    const focused = (el: HTMLElement | null) => win.document.activeElement === (el as unknown);
    const click = async (el: HTMLElement | null) => {
        el!.click();
        await tick();
    };
    // the focus left on the body, as Safari leaves it after a click; then Escape there
    const escapeOnBody = async () => {
        (win.document.activeElement as unknown as HTMLElement).blur();
        const e = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        win.document.body.dispatchEvent(e);
        await tick();
        return e.defaultPrevented;
    };
    show();
    // the filters: opened, the first choice has the keyboard
    await click($('.filter-btn'));
    assert.ok(focused($('.popover .groups button')), 'the first choice');
    assert.ok(await escapeOnBody());
    assert.ok(!$('.popover'));
    assert.ok(focused($('.filter-btn')), 'back on the button');
    assert.equal(await escapeOnBody(), false, 'closed: Escape is not taken');
    // the button again, and Reset view, close it and put the keyboard on the button
    await click($('.filter-btn'));
    await click($('.filter-btn'));
    assert.ok(!$('.popover') && focused($('.filter-btn')));
    await click($('.filter-btn'));
    await click($('.popover .reset'));
    assert.ok(!$('.popover') && focused($('.filter-btn')));
    // the More menu and the language menu
    for (const [button, menu] of [['.more-btn', '.more-menu'], ['.lang .lang-btn', '.lang-menu']] as const) {
        await click($(button));
        assert.ok(!!$(menu), menu);
        assert.ok(await escapeOnBody());
        assert.ok(!$(menu), menu);
        assert.ok(focused($(button)), button);
    }
    // the range form
    await click($('.more-btn'));
    await click($$('.more-menu [role="menuitemradio"]').at(-1)!);
    assert.ok(!!$('.range-form'));
    assert.ok(await escapeOnBody());
    assert.ok(!$('.range-form') && focused($('.more-btn')));
    // the accounts hint, with one account
    show({ loaded: { ...LOADED, snaps: [snap('mac', '2026-12-20T09:00:00Z', [row('2026-12-18', 'api', 'claude-opus-5-5', 'acc-p')], { accounts: { 'acc-p': { name: 'Personal', plan: 'max5x' } } })] } });
    // shown under the pointer, the focus elsewhere (a blur would hide it on its own)
    $('.info-btn')!.dispatchEvent(new win.Event('mouseenter', { bubbles: false }) as unknown as Event);
    await tick();
    assert.ok(!$('#acct-hint')!.hasAttribute('hidden') && !focused($('.info-btn')));
    assert.ok(await escapeOnBody());
    assert.ok($('#acct-hint')!.hasAttribute('hidden'));
});
