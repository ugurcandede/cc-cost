// The dashboard in Chromium, inside the Playwright image: node page.mjs <url>
// Prints what the page shows over the whole period as JSON: the total, the machines and the notices, and the page's
// errors. The page is closed at the end, so a page served by `cc-cost report` says goodbye.
import { chromium } from 'playwright';
import { en } from '../../src/i18n/en.ts';

const [url] = process.argv.slice(2);
const T = en.dash;
const browser = await chromium.launch();
try {
    // without motion: the first opening's count-up would be read half-way (this checks numbers, not motion)
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => {
        errors.push(`dialog: ${d.message()}`);
        void d.dismiss();
    });
    await page.goto(url);
    await page.locator('.periods').getByRole('radio', { name: T.periods.all, exact: true }).click();
    await page.locator('.periods [aria-checked="true"]', { hasText: T.periods.all }).waitFor();
    const total = await page.locator('.receipt .total').textContent();
    const notices = await page.locator('.notices li').allTextContents();
    await page.locator('.side-nav a[href="#machines"]').click();
    await page.locator('[data-screen="machines"]').waitFor();
    // each row's machine, without the accounts under it
    const machines = await page.locator('.machines .list tbody th').evaluateAll((ths) => ths.map((th) => th.firstChild.textContent));
    // the page says goodbye from pagehide (sendBeacon), which the browser sends once the page is gone: the browser
    // stays until a served page's server has stopped (a request outside its token's path keeps nothing up), or 15 s;
    // `stopped` is the time from the page's close to then, null when it did not stop
    const gone = page.waitForEvent('close');
    const closed = Date.now();
    await page.close({ runBeforeUnload: true });
    await gone;
    let stopped = null;
    if (new URL(url).searchParams.has('serve')) {
        while (Date.now() - closed < 15_000) {
            try {
                await fetch(new URL('/', url));
            } catch {
                stopped = Date.now() - closed;
                break;
            }
            await new Promise((r) => setTimeout(r, 200));
        }
    }
    console.log(JSON.stringify({ total, notices, machines, errors, stopped }));
} finally {
    await browser.close();
}
