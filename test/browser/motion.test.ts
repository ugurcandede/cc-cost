import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import { configDir } from '../../src/cli/config.ts';
import { usd } from '../../src/dashboard/format.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { proofFolder } from './proof.ts';
import { serveFolder } from './server.ts';

// The page's motion (style.css, motion.ts) in real engines, motion allowed unless a test says otherwise: the menus'
// entry, the screen's transition (where the engine has View Transitions: each test says whether it ran), the keyboard,
// rapid clicks, the first opening, the docked sidebar's fold, a long screen left from its bottom; and under reduced
// motion nothing that moves. A resize, a reload and Retry never start a transition. The data folder is written by the
// CLI (node src/cli/bin.ts, a home of its own, --offline), as in dashboard.test.ts.

const ENGINES: Record<string, () => Promise<Browser>> = {
    chromium: () => chromium.launch(),
    firefox: () => firefox.launch(),
    webkit: () => webkit.launch(),
};
const names = (process.env.CC_COST_BROWSERS ?? 'chromium firefox webkit').split(/[\s,]+/).filter(Boolean);
const base = process.env.CC_COST_PROOF_DIR ? proofFolder(process.env.CC_COST_PROOF_DIR) : tempDir('cc-cost-motion-');
const BIN = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');

type Env = Record<string, string | undefined>;

function home(data: string, claude: string): Env {
    const dir = tempDir('cc-cost-motion-home-');
    const env: Env = {
        ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'AppData'), XDG_CONFIG_HOME: path.join(dir, '.config'),
        CLAUDE_CONFIG_DIR: claude, CC_COST_DIR: data, CC_COST_TASK: 'cc-cost-test', NO_COLOR: '1', CI: '1',
    };
    const conf = configDir(env, process.platform);
    fs.mkdirSync(conf, { recursive: true });
    fs.writeFileSync(path.join(conf, 'config.json'), JSON.stringify({ timezone: 'UTC', machine: 'OFFICE-PC' }));
    return env;
}
const cc = (env: Env, ...args: string[]) => {
    const r = spawnSync(process.execPath, [BIN, ...args, '--offline'], { env, input: '', encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
};

// Every value <html data-motion> takes, from the page's start, in window.motions
const RECORD = () => {
    const w = window as unknown as { motions: string[] };
    w.motions = [];
    const watch = () => new MutationObserver(() => {
        const m = document.documentElement.dataset.motion;
        if (m) w.motions.push(m);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    if (document.documentElement) watch();
    else document.addEventListener('DOMContentLoaded', watch);
};
const motions = (page: Page) => page.evaluate(() => (window as unknown as { motions: string[] }).motions.splice(0));
// what would move: transform or translate in any running or filled animation or transition of the document
const moving = (page: Page) => page.evaluate(() => document.getAnimations().flatMap((a) => {
    const props = ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) => Object.keys(k));
    const t = (a as Animation & { transitionProperty?: string }).transitionProperty;
    return [...props, ...(t ? [t] : [])];
}).filter((p) => p === 'transform' || p === 'translate'));
// no transition running, and two frames drawn since
const still = (page: Page) => page.waitForFunction(() => !document.documentElement.hasAttribute('data-motion'))
    .then(() => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

for (const name of names) {
    const launch = ENGINES[name];
    if (!launch) throw new Error(`unknown browser ${name}; use ${Object.keys(ENGINES).join(', ')}`);

    describe(name, () => {
        let browser: Browser;
        let motion: BrowserContext;
        let reduced: BrowserContext;
        let server: Awaited<ReturnType<typeof serveFolder>>;
        let url = '';
        let total = '';
        let vt = false; // whether the engine has View Transitions
        const problems: string[] = [];
        const pages: Page[] = [];
        const folder = path.join(base, 'motion', name);

        before(async () => {
            fs.rmSync(folder, { recursive: true, force: true });
            fs.mkdirSync(folder, { recursive: true });
            // ten days up to yesterday, so the 30 days the page opens on have bars
            const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
            const claude = claudeDir({ 'm.jsonl': Array.from({ length: 10 }, (_, i) =>
                call(`m-${i}`, { timestamp: `${day(i + 1)}T10:00:00.000Z`, sessionId: 'm' }, { output_tokens: 50_000 * (i + 1) })) });
            const env = home(folder, claude);
            cc(env, 'report', '--no-open');
            total = usd(JSON.parse(cc(env, 'daily', '--json', '--no-sync')).totals.cost);
            // a copy of the page with no data beside it: the failed state, and Retry
            fs.mkdirSync(path.join(folder, 'empty'));
            fs.copyFileSync(path.join(folder, 'dashboard.html'), path.join(folder, 'empty', 'dashboard.html'));
            fs.cpSync(path.join(folder, 'dashboard'), path.join(folder, 'empty', 'dashboard'), { recursive: true });
            server = await serveFolder(folder);
            url = `${server.url}/dashboard.html`;
            browser = await launch();
            const options = { locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1280, height: 700 } };
            motion = await browser.newContext({ ...options, reducedMotion: 'no-preference' });
            reduced = await browser.newContext({ ...options, reducedMotion: 'reduce' });
            for (const c of [motion, reduced]) await c.addInitScript(RECORD);
        });
        after(async () => {
            await browser?.close();
            await server?.close();
        });
        beforeEach(() => {
            problems.length = 0;
        });
        // each test from the view's defaults: the choices one test saves are forgotten
        afterEach(async () => {
            await pages.find((p) => p.url().startsWith(url))?.evaluate(() => localStorage.clear());
            await Promise.all(pages.splice(0).map((p) => p.close()));
        });

        const open = async (context = motion, at = `${url}#overview`) => {
            const page = await context.newPage();
            pages.push(page);
            page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
            // a file the server does not have (the favicon; the data, on the page without it) is not the page's error
            page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && problems.push(`console: ${m.text()}`));
            await page.goto(at);
            await page.locator('[data-screen], .failed').first().waitFor();
            vt = await page.evaluate(() => 'startViewTransition' in document);
            return page;
        };
        const screen = (page: Page, s: string) => page.locator(`[data-screen="${s}"]`).waitFor();

        test('the first opening: the bars rise and the total counts up to the exact amount, once; returning to the overview does not replay it', async (t) => {
            const page = await open();
            await page.locator('.daily.intro .day').first().waitFor();
            const grow = await page.locator('.daily .day path').first().evaluate((p) => p.getAnimations().map((a) => (a as CSSAnimation).animationName));
            assert.deepEqual(grow, ['motion-grow']);
            await page.waitForFunction((want) => {
                const el = document.querySelector('.receipt .total');
                return !!el && el.childElementCount === 0 && el.textContent === want;
            }, total);
            await page.locator('.daily.intro').waitFor({ state: 'detached' });
            await page.locator('.side-nav a[href="#models"]').click();
            await screen(page, 'models');
            await still(page);
            await page.locator('.side-nav a[href="#overview"]').click();
            await screen(page, 'overview');
            await still(page);
            assert.deepEqual([await page.locator('.daily.intro').count(), await page.locator('.receipt .total [aria-hidden]').count()], [0, 0]);
            assert.equal(await page.locator('.receipt .total').textContent(), total);
            assert.deepEqual(problems, []);
            t.diagnostic(`${name}: View Transitions ${vt ? 'supported' : 'not supported'}`);
        });

        test('opening More starts its entry on .more-menu', async () => {
            const page = await open();
            const started = await page.evaluate(async () => {
                document.querySelector<HTMLElement>('.more-btn')!.click();
                await new Promise((r) => setTimeout(r));
                return document.querySelector('.more-menu')!.getAnimations().map((a) => (a as CSSTransition).transitionProperty).sort();
            });
            assert.deepEqual(started, ['opacity', 'translate']);
            assert.deepEqual(problems, []);
        });

        test('a screen change by mouse and by keyboard: a transition where the engine has them; a period in place, without one; the focus kept on the control used, no console error', async (t) => {
            const page = await open();
            await still(page);
            await motions(page);
            await page.locator('.side-nav a[href="#models"]').click();
            await screen(page, 'models');
            await still(page);
            assert.deepEqual(await motions(page), vt ? ['screen'] : []);
            // Enter on a link
            const link = page.locator('.side-nav a[href="#sessions"]');
            await link.focus();
            await page.keyboard.press('Enter');
            await screen(page, 'sessions');
            await still(page);
            assert.deepEqual(await motions(page), vt ? ['screen'] : []);
            assert.equal(await link.evaluate((a) => a === document.activeElement), true);
            // Enter on a period button
            const week = page.locator('.periods').getByRole('radio', { name: '7 days', exact: true });
            await week.focus();
            await page.keyboard.press('Enter');
            await page.locator('.periods [aria-checked="true"]', { hasText: '7 days' }).waitFor();
            await still(page);
            assert.deepEqual(await motions(page), ['change']);
            assert.equal(await week.evaluate((b) => b === document.activeElement), true);
            assert.deepEqual(problems, []);
            t.diagnostic(`${name}: View Transitions ${vt ? 'ran' : 'not supported, the changes applied directly'}`);
        });

        test('rapid clicks end on the last one\'s screen and period', async () => {
            const page = await open();
            await still(page);
            for (const s of ['models', 'projects', 'sessions', 'limits']) await page.locator(`.side-nav a[href="#${s}"]`).click();
            await screen(page, 'limits');
            await still(page);
            assert.equal(await page.locator('h1').textContent(), 'Limits and plans');
            assert.equal(await page.locator('.side-nav a[aria-current="page"]').getAttribute('href'), '#limits');
            for (const p of ['7 days', 'All', 'Today']) await page.locator('.periods').getByRole('radio', { name: p, exact: true }).click();
            await still(page);
            assert.equal(await page.locator('.periods [aria-checked="true"]').textContent(), 'Today');
            assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cc-cost-view')!).period), 'today');
            assert.deepEqual(problems, []);
        });

        // Chromium with View Transitions: the animations slowed tenfold and the page pictured before `act`, six times on
        // the way, and once `done` says it ended. Per picture: the colour of the main column's left padding (the page's
        // own), its mean brightness, and the share of the sidebar's pixels unlike the first picture's and the last's.
        // Elsewhere `act` and `done` only.
        const pictured = async (page: Page, act: () => Promise<unknown>, done: () => Promise<unknown>) => {
            const cdp = name === 'chromium' && vt ? await page.context().newCDPSession(page) : undefined;
            if (!cdp) {
                await act();
                await done();
                return undefined;
            }
            await cdp.send('Animation.enable');
            await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
            const shots: Buffer[] = [await page.screenshot()];
            await act();
            for (let i = 0; i < 6; i++) {
                shots.push(await page.screenshot());
                await page.waitForTimeout(250);
            }
            await done();
            await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
            shots.push(await page.screenshot());
            const side = await page.locator('.side').evaluate((s) => Math.round(s.getBoundingClientRect().right));
            const reader = await motion.newPage();
            pages.push(reader);
            return reader.evaluate(async ({ pngs, x }) => {
                const out: { pad: number[]; mean: number; side: Uint8ClampedArray }[] = [];
                for (const b64 of pngs) {
                    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
                    const canvas = new OffscreenCanvas(img.width, img.height);
                    const g = canvas.getContext('2d')!;
                    g.drawImage(img, 0, 0);
                    const pad = [...g.getImageData(x + 12, Math.round(img.height / 2), 1, 1).data].slice(0, 3);
                    const area = g.getImageData(x, 0, img.width - x, img.height).data;
                    let sum = 0;
                    for (let i = 0; i < area.length; i += 4) sum += (area[i]! + area[i + 1]! + area[i + 2]!) / 3;
                    out.push({ pad, mean: sum / (area.length / 4), side: g.getImageData(0, 0, x - 1, img.height).data });
                }
                const unlike = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
                    let n = 0;
                    for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!)) > 8) n++;
                    return n / (a.length / 4);
                };
                return out.map((o) => ({ pad: o.pad, mean: o.mean, first: unlike(o.side, out[0]!.side), last: unlike(o.side, out.at(-1)!.side) }));
            }, { pngs: shots.map((b) => b.toString('base64')), x: side });
        };
        // the sidebar as it was or as it ends in every picture, never between: no fade, no blink, the mark switched
        const steady = (stats: { first: number; last: number }[]) => {
            for (const [i, s] of stats.entries())
                assert.ok(Math.min(s.first, s.last) < 0.001, `picture ${i}: the sidebar ${(s.first * 100).toFixed(2)}% unlike the first, ${(s.last * 100).toFixed(2)}% unlike the last`);
        };

        test('a long screen left from its bottom: the next screen starts at the top, the page never darkens on the way, the sidebar stays still', async (t) => {
            const page = await open(motion, `${url}#limits`);
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            assert.ok(await page.evaluate(() => window.scrollY) > 0, 'Limits and plans scrolls');
            const stats = await pictured(page, () => page.locator('.side-nav a[href="#machines"]').click(), async () => {
                await screen(page, 'machines');
                await still(page);
            });
            assert.equal(await page.evaluate(() => window.scrollY), 0);
            assert.equal(await page.locator('h1').textContent(), 'Machines');
            assert.deepEqual(problems, []);
            if (!stats) return t.diagnostic(`${name}: ends at the top; frames not pictured (${vt ? 'Chromium only' : 'no View Transitions'})`);
            const ends = Math.min(stats[0]!.mean, stats.at(-1)!.mean);
            t.diagnostic(`${name}: main column brightness ${stats.map((s) => s.mean.toFixed(0)).join(' ')}`);
            for (const [i, s] of stats.entries()) {
                // #F2F3F5, the light page's background
                assert.ok(Math.abs(s.pad[0]! - 0xf2) <= 6 && Math.abs(s.pad[1]! - 0xf3) <= 6 && Math.abs(s.pad[2]! - 0xf5) <= 6, `picture ${i}: padding ${s.pad}`);
                assert.ok(s.mean >= ends - 12, `picture ${i}: brightness ${s.mean.toFixed(0)}, the ends ${ends.toFixed(0)}`);
            }
            steady(stats);
        });

        test('an account picked: its mark switches at once, the sidebar stays still through the fade', async (t) => {
            const page = await open();
            await still(page);
            const account = page.locator('.side .acct').nth(1);
            const stats = await pictured(page, () => account.click(), async () => {
                await page.waitForFunction(() => document.querySelectorAll('.side .acct')[1]?.getAttribute('aria-pressed') === 'true');
                await still(page);
            });
            assert.equal(await account.getAttribute('aria-pressed'), 'true');
            assert.deepEqual(problems, []);
            if (!stats) return t.diagnostic(`${name}: frames not pictured (${vt ? 'Chromium only' : 'no View Transitions'})`);
            steady(stats);
        });

        test('scrolled to the bottom, an account or a period picked: changed in place, no View Transition, no picture of the page, the screen fades up from half; no console error', async () => {
            const page = await open(motion, `${url}#limits`);
            await still(page);
            await motions(page);
            // the button found by its selector and text, pressed, then each frame for 400 ms
            const pick = (selector: string, text?: string) => page.evaluate(async ({ selector, text }) => {
                let transitions = 0;
                const start = (document as unknown as { startViewTransition?: (...a: unknown[]) => unknown }).startViewTransition;
                if (start) (document as unknown as { startViewTransition: unknown }).startViewTransition = (...a: unknown[]) => (transitions++, start.apply(document, a));
                window.scrollTo(0, document.documentElement.scrollHeight);
                const at = window.scrollY;
                const button = [...document.querySelectorAll<HTMLElement>(selector)].find((b) => text === undefined || b.textContent === text)!;
                button.click();
                let pictured = false;
                const fades = new Set<string>();
                const begun = performance.now();
                while (performance.now() - begun < 400) {
                    await new Promise((r) => requestAnimationFrame(r));
                    pictured ||= document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'));
                    for (const a of document.querySelector('.screen')!.getAnimations())
                        fades.add(JSON.stringify((a.effect as KeyframeEffect).getKeyframes().map((k) => k.opacity)));
                }
                return { at, transitions, pictured, fades: [...fades] };
            }, { selector, text });
            for (const r of [await pick('.side .acct:nth-of-type(2)'), await pick('.periods [role="radio"]', '7 days')]) {
                assert.ok(r.at > 0, 'scrolled');
                assert.deepEqual([r.transitions, r.pictured], [0, false]);
                assert.deepEqual(r.fades, ['["0.5","1"]']);
            }
            assert.equal(await page.locator('.side .acct').nth(1).getAttribute('aria-pressed'), 'true');
            await page.locator('.periods [aria-checked="true"]', { hasText: '7 days' }).waitFor();
            assert.deepEqual(await motions(page), ['change', 'change']);
            assert.deepEqual(problems, []);
        });

        test('the docked sidebar\'s fold: its width slides, no transition pictures the page; the chart fits once, at the end; under reduced motion it folds at once', async (t) => {
            // the button pressed, then each frame for 400 ms: the sidebar's width, the chart's, and any picture of the page
            const fold = (page: Page) => page.evaluate(async () => {
                const side = document.querySelector('.side')!;
                const chart = () => document.querySelector('.daily svg')!.getAttribute('width');
                const widths: number[] = [];
                const charts = [chart()];
                let pictured = false;
                (document.querySelector('.side-head .icon-btn') as HTMLElement).click();
                const start = performance.now();
                while (performance.now() - start < 400) {
                    await new Promise((r) => requestAnimationFrame(r));
                    widths.push(side.getBoundingClientRect().width);
                    if (chart() !== charts.at(-1)) charts.push(chart());
                    pictured ||= document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'));
                }
                return { widths, charts, pictured };
            });
            const page = await open();
            await still(page);
            await motions(page);
            const folded = await fold(page);
            const opened = await fold(page);
            assert.deepEqual(await motions(page), [], 'no View Transition');
            for (const [r, end] of [[folded, 72], [opened, 272]] as const) {
                assert.equal(r.pictured, false, 'no picture of the page over it');
                assert.equal(r.widths.at(-1), end);
                assert.equal(r.charts.length, 2, `the chart drawn once, at the end: ${r.charts.join(' → ')}`);
                if (name === 'chromium') assert.ok(r.widths.some((w) => w > 72 && w < 272), `mid-way: ${r.widths.join(', ')}`);
            }
            assert.equal(opened.charts.at(-1), folded.charts[0], 'back to its width');
            const calm = await open(reduced);
            await still(calm);
            const instant = await fold(calm);
            assert.deepEqual(instant.widths.filter((w) => w !== 72), [], 'at once under reduced motion');
            // opened again, at once: this context keeps the choice for the tests after this one
            assert.deepEqual((await fold(calm)).widths.filter((w) => w !== 272), []);
            assert.deepEqual(problems, []);
            t.diagnostic(`${name}: fold in ${folded.widths.findIndex((w) => w === 72) + 1} frames; the chart ${folded.charts.join(' → ')} px`);
        });

        test('one account: the "i" by the Accounts heading shows its tooltip on hover and on focus, whole inside the window, on a wide window and in the narrow overlay; the pointer can rest on it; Escape hides it', async () => {
            const page = await open();
            const inside = () => page.evaluate(() => {
                const tip = document.querySelector('#acct-hint')!;
                if (tip.hasAttribute('hidden')) return 'hidden';
                const b = tip.getBoundingClientRect();
                const html = document.documentElement;
                const out = b.left < 0 || b.top < 0 || b.right > html.clientWidth || b.bottom > html.clientHeight;
                // above the sidebar's content: its middle is the tooltip's own
                const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('#acct-hint');
                return out ? `outside: ${b.left},${b.top}–${b.right},${b.bottom}` : top ? 'inside' : 'covered';
            });
            for (const [width, height] of [[1440, 900], [900, 700]] as const) {
                await page.setViewportSize({ width, height });
                if (width < 1024) {
                    await page.locator('.side.collapsed').waitFor();
                    await page.locator('.side-head .icon-btn').click();
                    await page.locator('.side.overlay').waitFor();
                    await page.waitForTimeout(300);
                }
                const icon = page.locator('.side-accounts .info-btn');
                await icon.hover();
                assert.equal(await inside(), 'inside', `${width}: hover`);
                // the pointer crosses onto the tooltip and it stays (WCAG 1.4.13); gone, it hides a moment later
                await page.locator('#acct-hint').hover();
                await page.waitForTimeout(400);
                assert.equal(await inside(), 'inside', `${width}: the pointer on the tooltip`);
                await page.mouse.move(width - 10, height - 10);
                await page.waitForTimeout(400);
                assert.equal(await inside(), 'hidden', `${width}: the pointer gone`);
                await icon.focus();
                assert.equal(await inside(), 'inside', `${width}: focus`);
                await page.keyboard.press('Escape');
                assert.equal(await inside(), 'hidden', `${width}: Escape`);
            }
            assert.deepEqual(problems, []);
        });

        test('a resize, a reload and Retry never start a transition', async () => {
            const page = await open();
            await still(page);
            await motions(page);
            for (const width of [900, 1280, 1500]) {
                await page.setViewportSize({ width, height: 700 });
                await page.locator(width < 1024 ? '.side.collapsed' : '.side:not(.collapsed)').waitFor();
                await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            }
            await page.reload();
            await screen(page, 'overview');
            await page.waitForTimeout(300);
            assert.deepEqual(await motions(page), []);
            const failed = await open(motion, `${server.url}/empty/dashboard.html`);
            await failed.locator('.failed button').click();
            await failed.locator('.failed button').waitFor();
            await failed.waitForTimeout(300);
            assert.deepEqual(await motions(failed), []);
            await page.setViewportSize({ width: 1280, height: 700 });
            assert.deepEqual(problems, []);
        });

        test('the sidebar over the page: on a narrow window it widens and narrows over the rail\'s place, never leaving it bare; on a phone it slides over the strip\'s place, kept painted, and the strip fades back in; under reduced motion, fades only', async () => {
            // the button pressed, then each frame for 400 ms: the sidebar's box, classes and opacity, and whether the
            // strip's place is painted under it (the main column's ::before, style.css)
            const toggle = (page: Page) => page.evaluate(async () => {
                const side = document.querySelector('.side')!;
                (side.querySelector('.side-head .icon-btn') as HTMLElement).click();
                const frames: { left: number; right: number; width: number; height: number; cls: string; opacity: number; band: boolean; at: string }[] = [];
                // the centres of the logo, the fold button and the first screen's icon
                const centre = (sel: string) => {
                    const b = side.querySelector(sel)?.getBoundingClientRect();
                    return b ? `${Math.round(b.left + b.width / 2)},${Math.round(b.top + b.height / 2)}` : '-';
                };
                const start = performance.now();
                while (performance.now() - start < 400) {
                    await new Promise((r) => requestAnimationFrame(r));
                    const box = side.getBoundingClientRect();
                    frames.push({ left: box.left, right: box.right, width: box.width, height: box.height, cls: side.className, opacity: Number(getComputedStyle(side).opacity),
                        band: getComputedStyle(document.querySelector('.main')!, '::before').content !== 'none',
                        at: ['.brand-link svg', '.side-head .icon-btn', '.side-nav a svg'].map(centre).join(' ') });
                }
                return frames;
            });
            const between = (w: number) => w > 72.5 && w < 271.5;
            for (const context of [motion, reduced]) {
                const calm = context === reduced;
                // a narrow window
                const page = await open(context);
                await page.setViewportSize({ width: 900, height: 600 });
                await page.locator('.side.collapsed').waitFor();
                for (const opening of [true, false]) {
                    const frames = await toggle(page);
                    const where = `900×600 ${opening ? 'opening' : 'closing'}${calm ? ', reduced motion' : ''}`;
                    for (const [k, f] of frames.entries()) {
                        assert.ok(f.left <= 0.5 && f.right >= 71.5, `${where}, frame ${k}: the rail's place covered (${f.left}–${f.right})`);
                        assert.ok(f.width >= 71.5 && f.width <= 272.5, `${where}, frame ${k}: width ${f.width}`);
                        if (k) assert.ok(opening ? f.width >= frames[k - 1]!.width - 0.5 : f.width <= frames[k - 1]!.width + 0.5, `${where}, frame ${k}: ${frames.map((x) => Math.round(x.width)).join(' ')}`);
                    }
                    assert.equal(Math.round(frames.at(-1)!.width), opening ? 272 : 72, where);
                    assert.equal(frames.at(-1)!.cls, opening ? 'side overlay' : 'side collapsed reveal', where);
                    // closing, the rail's layout from the start: in every frame over the page, the logo, the fold button
                    // and the first icon already where the rail has them
                    if (!opening) {
                        const closing = frames.filter((f) => f.cls.includes('closing'));
                        assert.ok(closing.length > 0, `${where}: a closing state`);
                        for (const [k, f] of closing.entries()) assert.equal(f.at, frames.at(-1)!.at, `${where}, closing frame ${k}: nothing moves`);
                    }
                    if (calm) assert.equal(frames.some((f) => between(f.width)), false, `${where}: no width animation`);
                    else if (name === 'chromium') assert.ok(frames.some((f) => between(f.width)), `${where}: mid-way ${frames.map((x) => Math.round(x.width)).join(' ')}`);
                }
                // a phone
                await page.setViewportSize({ width: 390, height: 844 });
                await page.locator('.side.collapsed').waitFor();
                await page.waitForTimeout(200);
                for (const opening of [true, false]) {
                    const frames = await toggle(page);
                    const where = `390×844 ${opening ? 'opening' : 'closing'}${calm ? ', reduced motion' : ''}`;
                    for (const [k, f] of frames.entries())
                        assert.ok(f.band || (f.cls.includes('collapsed')), `${where}, frame ${k}: neither the strip nor its place painted (${f.cls})`);
                    const last = frames.at(-1)!;
                    if (opening) assert.equal(last.cls, 'side overlay', where);
                    else {
                        assert.deepEqual([last.cls, Math.round(last.width), Math.round(last.height), last.opacity], ['side collapsed reveal', 390, 57, 1], where);
                        const strip = frames.filter((f) => f.cls.includes('collapsed')).map((f) => f.opacity);
                        assert.ok(strip[0]! < 1, `${where}: the strip fades in: ${strip.join(' ')}`);
                    }
                }
            }
            assert.deepEqual(problems, []);
        });

        test('the sidebar over the page slides in on a phone; under reduced motion it only fades, and nothing anywhere moves', async () => {
            const page = await open();
            await page.setViewportSize({ width: 390, height: 844 });
            await page.locator('.side.collapsed').waitFor();
            await page.locator('.side-head .icon-btn').click();
            await page.locator('.side.overlay').waitFor();
            assert.ok((await moving(page)).includes('translate'), 'the slide is seen moving here');
            const calm = await open(reduced);
            const seen: string[] = [];
            const look = async () => seen.push(...await moving(calm));
            assert.equal(await calm.locator('.daily.intro').count(), 0);
            await look();
            await calm.locator('.more-btn').click();
            await calm.locator('.more-menu').waitFor();
            await look();
            await calm.keyboard.press('Escape');
            await calm.locator('.side-nav a[href="#models"]').click();
            await screen(calm, 'models');
            await look();
            await calm.locator('.periods').getByRole('radio', { name: 'All', exact: true }).click();
            await calm.locator('.side-head .icon-btn').click();
            await calm.locator('.side.collapsed').waitFor();
            await look();
            await calm.setViewportSize({ width: 900, height: 700 });
            await calm.locator('.side.collapsed').waitFor();
            await calm.locator('.side-head .icon-btn').click();
            await calm.locator('.side.overlay').waitFor();
            await look();
            assert.deepEqual(seen, []);
            // only the theme's cross-fade, kept short, of all the transitions
            await calm.locator('.themes [aria-label="Dark"]').click();
            await calm.locator('.cc.dark').waitFor();
            await still(calm);
            assert.deepEqual(await motions(calm), vt ? ['change', 'theme'] : ['change']);
            assert.deepEqual(problems, []);
        });
    });
}
