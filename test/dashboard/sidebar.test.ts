import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import * as cli from '../../src/cli/format.ts';
import { PRICING_URL, storedTable } from '../../src/core/pricing.ts';
import { PERIODS } from '../../src/core/view.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { marks } from '../../src/dashboard/sidebar.ts';
import { dimensionJson } from '../../src/reports/reports.ts';
import { dom, FILTERS, LOADED, mac, pc, row, sel, TABLE, tick, tokens } from './fixture.ts';

// The sidebar's accounts with their cost and share, and its foot (the owner's mock A1): the data card, the theme and the
// language, the links.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts } = d;

const ABOUT = {
    version: '3.0.0', repo: 'https://github.com/ugurcandede/cc-cost', npm: 'https://www.npmjs.com/package/@ugurcandede/cc-cost',
    home: 'https://ugurcandede.github.io/apps/tools/cc-cost/', author: 'https://ugurcandede.github.io', authorName: 'Ugurcan Dede',
    profile: 'https://github.com/ugurcandede', handle: '@ugurcandede',
};

test('each account\'s cost and share of the choice, as the terminal\'s accounts report; every account\'s total first', async () => {
    const L = dict('en');
    for (const period of PERIODS)
        for (const f of FILTERS.filter((x) => !x.account)) {
            const s = sel(period, f);
            // the same choice in the page
            const json = dimensionJson(L, s.rows, 'accounts');
            const total = json.totals.cost;
            const want = new Map(json.accounts.map((a) => [a.account, `${cli.usd(a.cost)} · ${cli.pct(a.cost, total)}`]));
            d.page({ initial: { period, filters: f } });
            const shown = $$('.acct').slice(1).map((b) => [b.querySelector('.acct-name')!.textContent, b.querySelector('.acct-cost')!.textContent]);
            assert.deepEqual(shown, shown.map(([name]) => [name, want.get(name!) ?? '$0.00 · 0.0%']), `${period} ${JSON.stringify(f)}`);
            assert.equal(text('.acct .acct-cost'), cli.usd(total), 'all accounts: the total');
        }
    // the account chosen is not applied to the rows, so they add up to the total; its aria-label names the cost too
    d.page({ initial: { period: 'all', filters: { account: 'acc-w' } } });
    const costs = $$('.acct').slice(1).map((b) => Number(b.querySelector('.acct-cost')!.textContent!.split(' · ')[0]!.slice(1)));
    assert.ok(Math.abs(costs.reduce((a, b) => a + b, 0) - Number(text('.acct .acct-cost')!.slice(1))) < 0.02);
    assert.match($$('.acct')[3]!.getAttribute('aria-label')!, /^Work, Team Premium, \$125 \/ mo, [\d.]+×, \$[\d.]+ · [\d.]+%$/);
    await tick();
});

test('two accounts with one name stay two rows, told apart by their plan, each with its folder on hover', () => {
    const twin = { ...mac, accounts: { 'acc-a': { name: 'Work', plan: 'pro', folder: '.claude' }, 'acc-b': { name: 'Work', plan: 'max5x', folder: '.claude-work' } },
        rows: [row('2026-12-19', 'api', 's1', 'claude-opus-5-5', 'acc-a', tokens(2, 50_000)), row('2026-12-20', 'api', 's2', 'claude-opus-5-5', 'acc-b', tokens(1, 50_000))] };
    d.page({ loaded: { ...LOADED, snaps: [twin] } });
    assert.deepEqual($$('.acct .acct-name').slice(1).map((n) => [n.textContent, n.getAttribute('title')]), [['Work (Max 5x)', '.claude-work'], ['Work (Pro)', '.claude']]);
    assert.ok(!$$('.acct .acct-name')[0]!.hasAttribute('title'));
    // folded, two letters each, never the same; the full name in the button's label and title
    d.page({ loaded: { ...LOADED, snaps: [twin] }, collapsed: true });
    assert.deepEqual($$('.acct').map((b) => [b.textContent, b.getAttribute('aria-label')!.split(',')[0], b.getAttribute('title')!.split(',')[0]]),
        [['AA', 'All accounts', 'All accounts'], ['WM', 'Work (Max 5x)', 'Work (Max 5x)'], ['WP', 'Work (Pro)', 'Work (Pro)']]);
});

test('the rail\'s two letters: the first two words\' initials, else the first two letters, else the first letter and the place', () => {
    assert.deepEqual(marks(['All accounts', 'Personal', 'Work']), ['AA', 'Pe', 'Wo']);
    // initials that clash fall back to the first two letters; letters that still clash, to the place in the list
    assert.deepEqual(marks(['All accounts', 'An account with a long name', 'Side projects', 'Sponsored']), ['Al', 'An', 'Si', 'Sp']);
    assert.deepEqual(marks(['Tüm hesaplar', 'Work', 'work', 'İş (Pro)']), ['TH', 'W2', 'W3', 'İP']);
});

test('the data card: the machines and the newest sync, the prices in use, the days recorded; in both languages', () => {
    d.page();
    assert.equal(text('.data-card h2'), 'Data');
    const rows = () => $$('.data-card dt').map((dt) => [dt.textContent, (dt.nextElementSibling as HTMLElement).textContent]);
    assert.deepEqual(rows(), [['Sync', '2 machines · today 12:00'], ['Prices', `bundled · ${new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(TABLE.date))}`], ['Records', 'Nov 28 – Dec 20']]);
    const sync = $('.data-card dd')!;
    assert.equal(sync.className, '');
    assert.equal(sync.getAttribute('title'), 'mac: today 12:00\npc: 2026-12-16 12:00');
    assert.ok(!!sync.querySelector('.dot'));
    assert.equal($$('.data-card dd')[1]!.getAttribute('title'), 'bundled');
    // a table fetched from the pricing page: "pricing page", one line, its address in full on hover; in Turkish
    const live = storedTable({ ...storedTable(undefined), source: PRICING_URL, date: '2026-12-19T06:00:00.000Z' });
    d.page({ loaded: { ...LOADED, prices: live } });
    assert.equal(texts('.data-card dd')[1], 'pricing page · Dec 19');
    d.page({ loaded: { ...LOADED, prices: live }, lang: 'tr' });
    assert.equal(text('.data-card h2'), 'Veri');
    assert.deepEqual(rows(), [['Senkron', '2 makine · bugün 12:00'], ['Fiyatlar', 'fiyat sayfası · 19 Ara'], ['Kayıtlar', '28 Kas – 20 Ara']]);
    assert.equal($$('.data-card dd')[1]!.getAttribute('title'), PRICING_URL);
    d.page({ lang: 'tr', loaded: { ...LOADED, prices: TABLE } });
    assert.equal(texts('.data-card dd')[1], `paketle gelen · ${new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(TABLE.date))}`);
    // yesterday's and older syncs; records from another year carry it
    d.page({ loaded: { ...LOADED, snaps: [{ ...pc, updated: '2026-12-19T20:00:00Z', rows: [row('2025-12-30', 'x', 's', 'claude-opus-5-5', 'acc-w', tokens(1, 1000)), ...pc.rows] }] } });
    assert.deepEqual(rows()[0], ['Sync', '1 machine · yesterday 23:00']);
    assert.deepEqual(rows()[2], ['Records', 'Dec 30, 2025 – Dec 19']);
});

test('the data card: amber once even the newest sync is more than 2 days old, or none reads; no records, no line for them', () => {
    d.page({ loaded: { ...LOADED, snaps: [{ ...mac, updated: '2026-12-17T08:00:00Z' }, pc] } });
    const sync = $('.data-card dd')!;
    assert.equal(sync.className, 'stale');
    assert.equal(sync.textContent, '2 machines · 2026-12-17 11:00');
    d.page({ loaded: { ...LOADED, snaps: [{ ...mac, updated: 'soon', rows: [] }] } });
    assert.deepEqual([$('.data-card dd')!.className, $('.data-card dd')!.textContent], ['stale', '1 machine · unknown']);
    assert.deepEqual(texts('.data-card dt'), ['Sync', 'Prices']);
    d.page({ loaded: { ...LOADED, snaps: [] } });
    assert.equal(text('.data-card dd'), '0 machines · unknown');
});

test('the sidebar\'s parts: the head, then the screens and the accounts in a part that scrolls, then the foot, pinned below it', async () => {
    for (const collapsed of [false, true]) {
        d.page({ collapsed });
        assert.deepEqual($$('aside > *').map((e) => e.className), ['side-head', 'side-scroll', 'side-foot'], String(collapsed));
        assert.deepEqual($$('.side-scroll > *').map((e) => e.className), ['side-nav', 'side-accounts'], String(collapsed));
    }
    // the open overlay on a narrow window is the whole sidebar, card and links included
    d.page({ narrow: true, about: ABOUT });
    ($('[aria-label="Expand the sidebar"]') as HTMLElement).click();
    await tick();
    assert.equal($('aside')!.className, 'side overlay');
    assert.deepEqual($$('.side-foot > *').map((e) => e.className), ['data-card', 'view-row', 'rule', 'links-row']);
});

test('the foot: the theme and the language in one row, then a rule and the links: GitHub, npm and the website, each in a new tab', () => {
    d.page({ about: ABOUT });
    assert.deepEqual($$('.side-foot > *').map((e) => e.className), ['data-card', 'view-row', 'rule', 'links-row']);
    assert.deepEqual($$('.view-row > *').map((e) => e.className), ['themes', 'lang']);
    assert.equal(text('.links-row > span'), 'Links');
    assert.deepEqual($$('.links-row a').map((a) => [a.getAttribute('href'), a.getAttribute('aria-label'), a.getAttribute('target'), a.getAttribute('rel')]), [
        [ABOUT.repo, 'cc-cost on GitHub', '_blank', 'noopener noreferrer'],
        [ABOUT.npm, 'cc-cost on npm', '_blank', 'noopener noreferrer'],
        [ABOUT.home, 'Website', '_blank', 'noopener noreferrer'],
    ]);
    d.page({ about: ABOUT, lang: 'tr' });
    assert.equal(text('.links-row > span'), 'Bağlantılar');
    assert.deepEqual($$('.links-row a').map((a) => a.getAttribute('aria-label')), ['GitHub\'da cc-cost', 'npm\'de cc-cost', 'Web sitesi']);
    // collapsed: no card, no links; the theme and the language as two buttons
    d.page({ about: ABOUT, collapsed: true });
    assert.deepEqual($$('.side-foot > *').map((e) => e.className), ['view-row']);
    assert.deepEqual($$('.view-row > *').map((e) => e.className), ['icon-btn', 'lang']);
    assert.equal($$('aside a[target]').length, 0);
    // a page built without the links: no rule, no links, the logo alone
    d.page();
    assert.deepEqual($$('.side-foot > *').map((e) => e.className), ['data-card', 'view-row']);
    assert.equal($$('aside a[target]').length, 0);
    assert.equal(text('.brand'), 'cc-cost');
});

test('the logo opens the overview, in the page: open, on the rail, on a phone\'s strip, with or without the build\'s links; in both languages', () => {
    const brand = () => { const a = $('.side-head .brand-link')!; return [a.getAttribute('href'), a.getAttribute('aria-label'), a.getAttribute('title'), a.hasAttribute('target')]; };
    for (const props of [{ about: ABOUT }, { about: ABOUT, collapsed: true }, { about: ABOUT, phone: true, narrow: true }, {}]) {
        d.page({ ...props, route: 'models' });
        assert.deepEqual(brand(), ['#overview', 'cc-cost, Overview', 'Overview', false], JSON.stringify(props));
        assert.equal(!!$('.side-head .brand-link svg'), true);
    }
    d.page({ about: ABOUT, lang: 'tr' });
    assert.deepEqual(brand(), ['#overview', 'cc-cost, Genel bakış', 'Genel bakış', false]);
    assert.equal(text('.brand-link'), 'cc-costv3.0.0');
});

test('a phone: folded, the sidebar is a strip of the logo and its button; the button opens the whole sidebar over the page and closes it', async () => {
    d.page({ phone: true, narrow: true, about: ABOUT });
    assert.equal($('aside')!.className, 'side collapsed');
    assert.deepEqual($$('aside > *').map((e) => e.className), ['side-head']);
    assert.deepEqual($$('.side-head > *').map((e) => e.className), ['brand-link', 'icon-btn']);
    assert.ok(!$('.side-nav') && !$('.side-accounts') && !$('.side-foot'));
    ($('[aria-label="Expand the sidebar"]') as HTMLElement).click();
    await tick();
    assert.equal($('aside')!.className, 'side overlay');
    assert.deepEqual($$('aside > *').map((e) => e.className), ['side-head', 'side-scroll', 'side-foot']);
    assert.deepEqual($$('.side-foot > *').map((e) => e.className), ['data-card', 'view-row', 'rule', 'links-row']);
    ($('[aria-label="Collapse the sidebar"]') as HTMLElement).click();
    await tick();
    // whole while it slides out, then the strip
    assert.equal($('aside')!.className, 'side overlay closing');
    $('aside')!.dispatchEvent(new (d.win().Event)('animationend', { bubbles: true }) as unknown as Event);
    await tick();
    assert.deepEqual($$('aside > *').map((e) => e.className), ['side-head']);
});
