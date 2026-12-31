import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { pageFiles } from '../../src/cli/page.ts';
import { en } from '../../src/i18n/en.ts';
import { fill, hm, int, pct, plural, tokens, usd } from '../oracle/show.ts';
import { E, NOW, oracle, TZ } from '../oracle/world.ts';

// The oracle's main figures (test/fixtures/oracle/expected.json) on the built page (dist/, which `yarn build` makes
// first), opened from file:// in real engines: the data folder written by the two machines' syncs, in process at the
// oracle's times, with the page the sync writes beside it; the browser in the oracle's time zone, its clock from the
// oracle's now.

const ENGINES: Record<string, () => Promise<Browser>> = {
    chromium: () => chromium.launch(),
    firefox: () => firefox.launch(),
    webkit: () => webkit.launch(),
};
const names = (process.env.CC_COST_BROWSERS ?? 'chromium firefox webkit').split(/[\s,]+/).filter(Boolean);
const DIST = path.join(import.meta.dirname, '..', '..', 'dist');
const T = en.dash;

let url = '';
before(async () => {
    const { data } = await oracle({ pageFiles: () => pageFiles(DIST) });
    url = pathToFileURL(path.join(data, 'dashboard.html')).href;
});

const texts = (page: Page, q: string) => page.$$eval(q, (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));

for (const name of names) {
    const launch = ENGINES[name];
    if (!launch) throw new Error(`unknown browser ${name}; use ${Object.keys(ENGINES).join(', ')}`);

    describe(name, () => {
        let browser: Browser;
        let page: Page;
        before(async () => {
            browser = await launch();
            const context = await browser.newContext({ timezoneId: TZ, locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 1000 } });
            await context.clock.install({ time: NOW });
            page = await context.newPage();
            const problems: string[] = [];
            page.on('pageerror', (e) => problems.push(e.message));
            await page.goto(url);
            await page.waitForSelector('.receipt .total');
            assert.deepEqual(problems, [], 'no error in the page');
        });
        after(() => browser?.close());

        test('overview, 30 days: the total, the calls, right now, the models table', async () => {
            const e = E.page.periods['30d'];
            assert.equal((await texts(page, '.receipt .total'))[0], usd(e.total), 'API equivalent');
            const stats = await page.$$eval('.stats > div', (els) => els.map((x) => [x.querySelector('.muted')?.textContent, x.querySelector('.stat')?.textContent]));
            assert.ok(stats.some(([l, v]) => l === T.ov.calls && v === int(e.calls)), `calls: ${JSON.stringify(stats)}`);
            assert.ok(stats.some(([l, v]) => l === T.ov.perDay && v === usd(e.dailyAvg)), `daily average: ${JSON.stringify(stats)}`);
            assert.equal((await texts(page, '.now strong'))[0], usd(E.page.periods.today.total), 'today');
            const blocks = await page.$$eval('.now .block', (els) => els.map((x) => [...x.children].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim())));
            assert.deepEqual(blocks, E.page.rightNow.map((b: any) =>
                [fill(T.ov.block, { name: b.account }), fill(T.ov.blockLeft, { left: hm(b.minutesLeft), cost: usd(b.cost) })]), 'open blocks');
            const models = await page.$$eval('.tables section.card:first-child tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => (c.textContent ?? '').trim())));
            assert.deepEqual(models, e.models.slice(0, 4).map((m: any) => [m.model, usd(m.cost), pct(m.share), tokens(m.avgContext)]), 'models');
        });

        test('limits: the months, today\'s blocks', async () => {
            await page.goto(url + '#limits');
            await page.waitForSelector('.months tbody tr');
            const months = await page.$$eval('.months tbody tr', (trs) => trs.map((tr) => [...tr.children].slice(0, 4).map((c) => (c.textContent ?? '').trim())));
            const names: Record<string, string> = { '2026-10': 'October', '2026-11': 'November' };
            assert.deepEqual(months, E.page.periods['30d'].plan.map((m: any) => [names[m.month], int(m.days), usd(m.cost), usd(m.per30)]));
            const blocks = await page.$$eval('.lanes .blk', (els) => els.map((x) => x.getAttribute('aria-label')));
            const want = E.page.todayBlocks.map((b: any) => {
                const w = E.cli.blocks.find((x: any) => x.account === b.account && x.start === b.start);
                return [`${b.account}, ${b.start.slice(11)}–${b.end.slice(11)}`, usd(w.cost), plural(en.dash.at.calls, Math.round(w.calls)), ...(w.hits ? [plural(T.lm.hitCount, w.hits)] : []), ...(b.active ? [T.lm.open] : [])].join(', ');
            });
            assert.deepEqual([...blocks].sort(), [...want].sort());
        });
    });
}
