import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { configDir } from '../../src/cli/config.ts';
import { accountId } from '../../src/scan/accounts.ts';
import { sync as sync20 } from '../v2/sync.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { proofFolder } from './proof.ts';
import { serveFolder } from './server.ts';

// Every screen at every window width, light and dark, in English and Turkish, the sidebar open and folded where the
// width leaves it a choice: nothing may make the page scroll sideways, spill text out of its box, overlap a sibling or
// stick out of its parent. The data folder is written by the CLI (node src/cli/bin.ts, a home of its own, --offline)
// from transcripts made below, the same every run, and read at a fixed time with two 5-hour blocks open.

const ENGINES: Record<string, () => Promise<Browser>> = {
    chromium: () => chromium.launch(),
    firefox: () => firefox.launch(),
    webkit: () => webkit.launch(),
};
const names = (process.env.CC_COST_BROWSERS ?? 'chromium firefox webkit').split(/[\s,]+/).filter(Boolean);
const base = process.env.CC_COST_PROOF_DIR ? proofFolder(process.env.CC_COST_PROOF_DIR) : tempDir('cc-cost-layout-');
const BIN = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');

// 664: the window whose screen is COMPACT wide (header.ts) with the sidebar as icons; under 600, phones; the two tall
// windows leave some screens shorter than the window, where the footer must sit at its bottom
const SIZES = [[320, 700], [360, 780], [390, 844], [414, 896], [600, 900], [664, 900], [720, 900], [820, 900], [1024, 900], [1280, 900], [1440, 900], [1920, 900], [1440, 720],
    [390, 2400], [1440, 2000]] as const;
const SCREENS = ['overview', 'models', 'projects', 'sessions', 'attribution', 'machines', 'limits'];
// below this the sidebar is always icons (main.ts)
const NARROW = 1024;
// below this a phone: the sidebar folded is a strip across the top, opened it lies over the page (main.ts, style.css)
const PHONE = 600;

const NOW = new Date('2026-11-20T15:00:00Z');
const DAY = 864e5;
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];
// names of 40 characters or more, where a name can be long
const LONG = {
    machine: 'Workstation-with-a-rather-long-machine-name',
    project: 'a-project-with-a-rather-long-name-for-layouts',
    account: 'An account with a rather long name for layouts',
};

type Env = Record<string, string | undefined>;

// A home of its own for one machine, with its config
function home(data: string, config: Record<string, unknown>): Env {
    const dir = tempDir('cc-cost-layout-home-');
    const env: Env = {
        ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'AppData'), XDG_CONFIG_HOME: path.join(dir, '.config'),
        CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CC_COST_DIR: data, CC_COST_TASK: 'cc-cost-test', NO_COLOR: '1',
        CI: '1', // no statistics: nothing recorded or said, as in test/cli/e2e.test.ts
    };
    const conf = configDir(env, process.platform);
    fs.mkdirSync(conf, { recursive: true });
    fs.writeFileSync(path.join(conf, 'config.json'), JSON.stringify({ timezone: 'UTC', ...config }));
    return env;
}

const cc = (env: Env, ...args: string[]) => {
    const r = spawnSync(process.execPath, [BIN, ...args, '--offline'], { env, input: '', encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
};

// One account's Claude Code folder, logged in: calls on 40 days before NOW over three projects (in a Windows folder, on
// no git repository here, so each keeps its own name) and four models, some by an agent, a skill or an MCP server; a rate-limit hit on every `hits`th day; calls `open` hours before NOW.
// Their output is large, so the overview's total has five digits before the decimal point, as a heavy month's has
function account(uuid: string, organizationType: string, seed: number, open: number[] = [], hits = 0) {
    const lines: object[] = [];
    const at = (ms: number) => new Date(ms).toISOString();
    const add = (id: string, ms: number, i: number) => {
        const c = call(`${uuid}-${id}`, {
            timestamp: at(ms), sessionId: `${uuid}-${id.split('-')[0]}`, cwd: `Q:\\Projects\\${[LONG.project, 'api-server', 'web-app'][(seed + i) % 3]}`,
            ...(i % 4 === 1 && { isSidechain: true, attributionAgent: 'general-purpose' }),
            ...(i % 5 === 2 && { attributionSkill: 'review' }),
            ...(i % 7 === 3 && { attributionMcpServer: 'github' }),
        }, { output_tokens: 150 * (5_000 + ((seed * 7919 + i * 104_729) % 40_000)), cache_read_input_tokens: 20_000 + ((seed + i) % 9) * 30_000 });
        lines.push({ ...c, message: { ...c.message, model: MODELS[(seed + i) % MODELS.length] } });
    };
    let i = 0;
    for (let d = 40; d >= 1; d--) {
        const day = NOW.getTime() - d * DAY - 6 * 3600_000;
        for (let k = 0; k < 1 + ((d + seed) % 3); k++) add(`${d}-${k}`, day + k * 3600_000, i++);
        if (hits && d % hits === 0) lines.push({ timestamp: at(day + 3 * 3600_000), sessionId: `${uuid}-${d}`, quotaLimits: { rateLimitType: 'five_hour', status: 'rejected', resetsAt: Math.floor(day / 1000) + 4 * 3600 } });
    }
    open.forEach((h, k) => add(`0-${k}`, NOW.getTime() - h * 3600_000, i++));
    const dir = claudeDir({ 'a.jsonl': lines });
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid, organizationUuid: `${uuid}-org`, organizationType } }));
    return { dir, id: accountId(uuid, `${uuid}-org`) };
}

// What is wrong in the page as it is drawn now, and what of each table scrolls out of view: run in the page, so it
// uses no import
function problems(phone: boolean) {
    const found: string[] = [];
    const cut: string[] = [];
    const doc = document.documentElement;

    // the footer: on a page shorter than the window, at the window's bottom; on a longer one, 48 px or more after the
    // screen's content
    window.scrollTo(0, 0);
    const short = doc.scrollHeight <= doc.clientHeight + 1;
    const foot = document.querySelector('.main > .credit')!.getBoundingClientRect();
    const content = Math.max(...[...document.querySelectorAll('.screen > *')].map((el) => el.getBoundingClientRect().bottom));
    if (short && Math.abs(foot.bottom - doc.clientHeight) > 1) found.push(`a short page's footer ends at ${Math.round(foot.bottom)} px, not the window's bottom, ${doc.clientHeight}`);
    if (foot.top < content + 47) found.push(`the footer starts ${Math.round(foot.top - content)} px after the content, not 48 or more`);
    if (doc.scrollWidth > doc.clientWidth + 1) found.push(`page scrolls sideways by ${doc.scrollWidth - doc.clientWidth} px`);
    const name = (el: Element) => {
        const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '';
        const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
        return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text}"` : ''}`;
    };
    const shown = (el: Element) => {
        const s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden';
    };
    // a box meant to scroll or to cut its text short
    const clips = (el: Element) => getComputedStyle(el).overflowX !== 'visible';
    // what is placed over the page on purpose: a tooltip, the chart's peak label, a menu or popover, the limits' now line
    const overlay = (el: Element) => el.matches('.tip, .peak, .popover, .more-menu, .lang-menu, .range-form, .now-line');
    // a glyph box is taller than a tight line (a big figure's line-height of 1.05): a quarter of the font size over is
    // not a spill, a line wrapped in a box of fixed height is
    const within = (r: DOMRect, box: DOMRect, size = 4) =>
        r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - size / 4 && r.bottom <= box.bottom + size / 4;
    const all = [...document.querySelectorAll('.side, .side *, .main, .main *')].filter((el) => !el.closest('svg') || el.tagName === 'svg');

    for (const el of all) {
        if (!shown(el) || overlay(el)) continue;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        // text wider or taller than the box that holds it, unless a box on the way cuts it
        for (const node of el.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) continue;
            let box: Element = el;
            while (getComputedStyle(box).display.startsWith('inline') && !getComputedStyle(box).display.includes('-') && box.parentElement) {
                if (clips(box)) break;
                box = box.parentElement;
            }
            if (clips(box)) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const b = box.getBoundingClientRect();
            const size = parseFloat(getComputedStyle(el).fontSize);
            if ([...range.getClientRects()].some((t) => t.width && !within(t, b, size))) found.push(`text spills out of ${name(box)}`);
        }
        // text cut short must end in "…" and be whole in a title; a box that scrolls is not cutting
        const s = getComputedStyle(el);
        if (['hidden', 'clip'].includes(s.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.textContent!.trim()) {
            if (s.textOverflow !== 'ellipsis') found.push(`${name(el)} is clipped without "…"`);
            else if (!el.closest('[title]')) found.push(`${name(el)} ends in "…" with no title`);
        }
        // a box out of its parent, unless the parent scrolls or cuts it
        const parent = el.parentElement;
        if (parent && parent !== document.body && !clips(parent)) {
            const p = parent.getBoundingClientRect();
            if (r.right > p.right + 1 || r.left < p.left - 1) found.push(`${name(el)} sticks out of ${name(parent)} by ${Math.round(Math.max(r.right - p.right, p.left - r.left))} px`);
        }
        // boxes side by side or one under another that overlap; text runs (inline elements) flow and are not boxes
        const kids = [...el.children].filter((k) => shown(k) && !overlay(k) && !k.closest('svg') && getComputedStyle(k).display !== 'inline')
            .map((k) => [k, k.getBoundingClientRect()] as const).filter(([, k]) => k.width > 0 && k.height > 0);
        for (let a = 0; a < kids.length; a++)
            for (let c = a + 1; c < kids.length; c++) {
                const [ka, ra] = kids[a]!, [kc, rc] = kids[c]!;
                const x = Math.min(ra.right, rc.right) - Math.max(ra.left, rc.left), y = Math.min(ra.bottom, rc.bottom) - Math.max(ra.top, rc.top);
                if (x > 1 && y > 1) found.push(`${name(ka)} overlaps ${name(kc)}`);
            }
    }

    // a table wider than its box: the columns cut, and none of them a key one (the name, the cost…: [data-key])
    for (const wrap of document.querySelectorAll('.table-wrap')) {
        if (wrap.scrollWidth <= wrap.clientWidth + 1) continue;
        const box = wrap.getBoundingClientRect();
        const out = (el: Element) => shown(el) && !within(el.getBoundingClientRect(), box);
        const label = wrap.getAttribute('aria-label') ?? name(wrap.closest('section') ?? wrap);
        cut.push(`${label}: ${[...wrap.querySelectorAll('thead th')].filter(out).map((th) => th.textContent).join(', ')}`);
        for (const key of wrap.querySelectorAll('[data-key]')) if (out(key)) found.push(`${label}: key cell ${name(key)} is cut off`);
    }

    // the sidebar the window's height, and in place, scrolled to the bottom; on a phone, folded, the strip at the top.
    // The header stays at the top too (on a phone, below the strip's 57 px)
    window.scrollTo(0, doc.scrollHeight);
    const head = document.querySelector('.head')!.getBoundingClientRect();
    if (!short && Math.abs(head.top - (phone ? 57 : 0)) > 1) found.push(`scrolled down, the header is at ${Math.round(head.top)} px, not ${phone ? 57 : 0}`);
    const side = document.querySelector('.side')!.getBoundingClientRect();
    if (phone && document.querySelector('.side.collapsed')) {
        if (Math.abs(side.top) > 1) found.push(`scrolled down, the strip is at ${Math.round(side.top)} px, not 0`);
    } else if (Math.abs(side.top) > 1 || Math.abs(side.bottom - doc.clientHeight) > 1) found.push(`scrolled down, the sidebar runs from ${Math.round(side.top)} to ${Math.round(side.bottom)} px, not 0 to ${doc.clientHeight}`);
    window.scrollTo(0, 0);
    return { found: [...new Set(found)], cut, short };
}

for (const name of names) {
    const launch = ENGINES[name];
    if (!launch) throw new Error(`unknown browser ${name}; use ${Object.keys(ENGINES).join(', ')}`);

    describe(name, () => {
        let browser: Browser;
        let page: Page;
        let server: Awaited<ReturnType<typeof serveFolder>>;
        // beside dashboard.test.ts's folders when CC_COST_PROOF_DIR is shared, never in them
        const folder = path.join(base, 'layout', name);

        before(async () => {
            fs.rmSync(folder, { recursive: true, force: true });
            fs.mkdirSync(folder, { recursive: true });
            // four accounts on two machines, two blocks open, rate-limit hits, and a machine still in 2.0's form
            const a = account('u-long', 'claude_max', 1, [2.8, 2, 0.5], 6);
            const b = account('u-team', 'claude_team', 2, [], 9);
            const c = account('u-pro', 'claude_pro', 3, [0.9]);
            const d = account('u-free', 'claude_team', 4);
            await sync20({ syncDir: folder, machine: 'old pc', lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [claudeDir({ 'o.jsonl': [call('o', { timestamp: '2026-11-07T10:00:00.000Z' })] })] });
            cc(home(folder, { machine: LONG.machine, claudeDirs: [a.dir, b.dir], accounts: { [a.id]: { name: LONG.account }, [b.id]: { name: 'Work', plan: 'teamPremium', price: 150 } } }), 'sync');
            cc(home(folder, { machine: 'OFFICE-PC', claudeDirs: [c.dir, d.dir], accounts: { [c.id]: { name: 'Side projects' }, [d.id]: { name: 'Sponsored', plan: 'free' } } }), 'report', '--no-open');
            server = await serveFolder(folder);
            browser = await launch();
            // the layout at rest: no motion (motion.test.ts checks it)
            page = await browser.newPage({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' });
            await page.clock.setFixedTime(NOW);
        });
        after(async () => {
            await browser?.close();
            await server?.close();
        });

        test('every screen at every width, light and dark, English and Turkish, the sidebar open and folded (on a phone, the strip and opened over the page)', async (t) => {
            const errors: string[] = [];
            page.on('pageerror', (e) => errors.push(e.message));
            const found: string[] = [];
            const scrolled = new Set<string>(); // the tables wider than their box, with the columns cut, listed below
            const shorter = { phone: 0, wide: 0 }; // pages shorter than the window, whose footer was checked at its bottom
            // The page lays itself out again from what it measures (main.ts: fit): frames until the sizes hold
            const settle = () => page.evaluate(async () => {
                const sizes = () => [...document.querySelectorAll('.side, .main, .screen, .daily')].map((el) => el.clientWidth).join() + document.documentElement.scrollWidth;
                for (let last = ''; last !== sizes();) {
                    last = sizes();
                    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                }
            });
            await page.goto(`${server.url}/dashboard.html#overview`);
            // the fixture shows what it is meant to: both blocks open, the long account name, the 2.0 machine named, a
            // total with five digits before the decimal point
            await page.locator('[data-screen]').waitFor();
            assert.match(await page.locator('.receipt .total').innerText(), /\$\d{2},\d{3}\.\d\d/);
            assert.equal(await page.locator('.now .block').count(), 2);
            assert.equal(await page.locator('.side .acct-name', { hasText: LONG.account }).count(), 1);
            assert.equal(await page.locator('.notices li', { hasText: 'old pc' }).count(), 1);
            for (const lang of ['en', 'tr'])
                for (const theme of ['light', 'dark'])
                    for (const side of ['open', 'collapsed']) {
                        await page.evaluate((s) => Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v)), { 'cc-cost-lang': lang, 'cc-cost-theme': theme, 'cc-cost-side': side });
                        await page.reload();
                        await page.locator('[data-screen]').waitFor();
                        await page.evaluate(() => document.fonts.ready);
                        for (const [width, height] of SIZES) {
                            // under NARROW the sidebar is icons either way
                            if (side === 'collapsed' && width < NARROW) continue;
                            await page.setViewportSize({ width, height });
                            // the sidebar as the width wants it: a resize can take WebKit a few frames to report
                            await page.locator(width < NARROW || side === 'collapsed' ? '.side.collapsed' : '.side:not(.collapsed)').waitFor();
                            const phone = width < PHONE;
                            for (const screen of SCREENS) {
                                await page.evaluate((s) => (location.hash = s), screen);
                                await page.locator(`[data-screen="${screen}"]`).waitFor();
                                // a phone: folded (the strip), then opened over the page, then folded again for the next
                                for (const state of phone ? ['strip', 'opened'] : [width < NARROW ? 'icons' : side]) {
                                    if (state === 'opened') {
                                        await page.locator('.side-head .icon-btn').click();
                                        await page.locator('.side.overlay').waitFor();
                                    }
                                    await settle();
                                    const where = `${screen} ${width}×${height} ${theme} ${lang} sidebar ${state}`;
                                    const r = await page.evaluate(problems, phone);
                                    for (const p of r.found) found.push(`${where}: ${p}`);
                                    for (const c of r.cut) scrolled.add(`${screen} ${width}×${height} ${lang} sidebar ${state}: ${c}`);
                                    if (r.short) shorter[phone ? 'phone' : 'wide']++;
                                    if (state === 'opened') {
                                        await page.locator('.side-head .icon-btn').click();
                                        await page.locator('.side.collapsed').waitFor();
                                    }
                                }
                            }
                        }
                    }
            for (const c of scrolled) t.diagnostic(`scrolls: ${c}`);
            t.diagnostic(`pages shorter than the window: ${shorter.phone} on a phone, ${shorter.wide} wider`);
            assert.ok(shorter.phone > 0 && shorter.wide > 0, 'a short page on a phone and on a wide window');
            assert.deepEqual(errors, []);
            assert.deepEqual(found, []);
        });

        test('scrolled to the bottom, the header at the top opens its menus above the content: More, the range and the filters, on a wide window and a phone', async () => {
            const errors: string[] = [];
            page.on('pageerror', (e) => errors.push(e.message));
            // the menu's middle is the menu's own, not the content under it
            const onTop = (selector: string) => page.evaluate((sel) => {
                const box = document.querySelector(sel)!.getBoundingClientRect();
                return !!document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(sel);
            }, selector);
            for (const [width, height] of [[1280, 900], [390, 844]] as const) {
                await page.setViewportSize({ width, height });
                await page.goto(`${server.url}/dashboard.html#limits`);
                // the page as it opens, whatever the test before left saved
                await page.evaluate(() => localStorage.clear());
                await page.reload();
                await page.locator('[data-screen="limits"]').waitFor();
                // its rule: none at the top, shown once scrolled, where scroll-driven animations exist
                const rule = () => page.locator('.head').evaluate((h) => (CSS.supports('animation-timeline: scroll()') ? getComputedStyle(h).borderBottomColor : 'unsupported'));
                await page.evaluate(() => window.scrollTo(0, 0)); // a reload keeps where the page was
                await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
                const atTop = await rule();
                await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
                await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
                const scrolled = await rule();
                if (atTop !== 'unsupported') assert.deepEqual([atTop, scrolled === atTop], ['rgba(0, 0, 0, 0)', false], `${width}: the header's rule ${atTop} → ${scrolled}`);
                assert.ok(await page.evaluate(() => window.scrollY) > 0, `${width}: Limits and plans scrolls`);
                assert.equal(await page.locator('.head').evaluate((h) => Math.round(h.getBoundingClientRect().top)), width < PHONE ? 57 : 0, `${width}: the header`);
                await page.locator('.more-btn').click();
                await page.locator('.more-menu').waitFor();
                assert.ok(await onTop('.more-menu'), `${width}: More`);
                await page.locator('.more-menu [role="menuitemradio"]').last().click();
                await page.locator('.range-form').waitFor();
                assert.ok(await onTop('.range-form'), `${width}: the range`);
                await page.keyboard.press('Escape');
                await page.locator('.range-form').waitFor({ state: 'detached' });
                await page.locator('.filter-btn').click();
                await page.locator('.popover').waitFor();
                assert.ok(await onTop('.popover'), `${width}: the filters`);
                await page.keyboard.press('Escape');
                await page.locator('.popover').waitFor({ state: 'detached' });
            }
            assert.deepEqual(errors, []);
        });

        test('the notices hidden by their button stay hidden across a reload while they are the same; the focus goes to the heading', async () => {
            const errors: string[] = [];
            page.on('pageerror', (e) => errors.push(e.message));
            await page.setViewportSize({ width: 1280, height: 900 });
            await page.goto(`${server.url}/dashboard.html#overview`);
            await page.evaluate(() => localStorage.clear());
            await page.reload();
            await page.locator('.notices li', { hasText: 'old pc' }).waitFor();
            await page.locator('.notices-close').click();
            await page.locator('.notices').waitFor({ state: 'detached' });
            assert.equal(await page.evaluate(() => document.activeElement?.matches('.head h1')), true);
            await page.reload();
            await page.locator('[data-screen]').waitFor();
            assert.equal(await page.locator('.notices').count(), 0);
            // forgotten: the notices back
            await page.evaluate(() => localStorage.removeItem('cc-cost-notices'));
            await page.reload();
            await page.locator('.notices li', { hasText: 'old pc' }).waitFor();
            assert.deepEqual(errors, []);
        });
    });
}
