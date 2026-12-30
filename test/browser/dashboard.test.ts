import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import { configDir } from '../../src/cli/config.ts';
import { usd } from '../../src/dashboard/format.ts';
import { fill } from '../../src/i18n/index.ts';
import { en } from '../../src/i18n/en.ts';
import { sync as sync20 } from '../v2/sync.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { proofFolder } from './proof.ts';
import { serveFolder } from './server.ts';

// The built page (dist/, which `yarn build` makes first) over a data folder the 3.0 CLI wrote from fake transcripts,
// in real engines: opened from file:// and from a plain web server, and SSH mode's address served from memory. Every
// CLI run is node src/cli/bin.ts spawned on a home of its own, --offline, --no-open, as test/cli/e2e.test.ts does.

const ENGINES: Record<string, () => Promise<Browser>> = {
    chromium: () => chromium.launch(),
    firefox: () => firefox.launch(),
    webkit: () => webkit.launch(),
};
const names = (process.env.CC_COST_BROWSERS ?? 'chromium firefox webkit').split(/[\s,]+/).filter(Boolean);
const base = process.env.CC_COST_PROOF_DIR ? proofFolder(process.env.CC_COST_PROOF_DIR) : tempDir('cc-cost-browser-');

const BIN = path.join(import.meta.dirname, '..', '..', 'src', 'cli', 'bin.ts');
const T = en.dash;
const posix = { skip: process.platform === 'win32' && 'the fake ssh is a POSIX sh script' };

// Review Focus #1: space, ', #, % and non-ASCII in a machine name (one cannot hold ?: validMachine) and in the folder's
const ODD = "Uğur's Mac #1 %20";
const FOLDER = `data #1 %20 ğ${process.platform === 'win32' ? '' : ' ?'}`;

type Env = Record<string, string | undefined>;

// A home of its own for one machine, with its config
function home(data: string, claude: string, config: Record<string, string>, over: Env = {}): Env {
    const dir = tempDir('cc-cost-browser-home-');
    const env: Env = {
        ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'AppData'), XDG_CONFIG_HOME: path.join(dir, '.config'),
        CLAUDE_CONFIG_DIR: claude, CC_COST_DIR: data, CC_COST_TASK: 'cc-cost-test', NO_COLOR: '1',
        CI: '1', // no statistics: nothing recorded or said, as in test/cli/e2e.test.ts
        ...over,
    };
    const conf = configDir(env, process.platform);
    fs.mkdirSync(conf, { recursive: true });
    fs.writeFileSync(path.join(conf, 'config.json'), JSON.stringify({ timezone: 'UTC', ...config }));
    return env;
}

const cc = (env: Env, ...args: string[]) => {
    const r = spawnSync(process.execPath, [BIN, ...args, '--offline'], { env, input: '', encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
};
// The CLI's total for the same data, as the page writes it
const cliTotal = (env: Env) => usd(JSON.parse(cc(env, 'daily', '--json', '--no-sync')).totals.cost);

// Calls whose output alone makes the cost: one per given day
const transcripts = (days: string[], session: string) =>
    claudeDir({ [`${session}.jsonl`]: days.map((d, i) => call(`${session}-${i}`, { timestamp: `${d}T10:00:00.000Z`, sessionId: session }, { output_tokens: 100_000 * (i + 1) })) });

for (const name of names) {
    const launch = ENGINES[name];
    if (!launch) throw new Error(`unknown browser ${name}; use ${Object.keys(ENGINES).join(', ')}`);

    describe(name, () => {
        let browser: Browser;
        let context: BrowserContext;
        // per test: what went wrong in its pages, and the pages, closed after it whatever happened
        const problems: string[] = [];
        const pages: Page[] = [];
        beforeEach(() => {
            problems.length = 0;
        });
        afterEach(async () => {
            await Promise.all(pages.splice(0).map((p) => p.close()));
        });

        const open = async () => {
            const page = await context.newPage();
            pages.push(page);
            page.on('dialog', (d) => {
                problems.push(`dialog: ${d.message()}`);
                void d.dismiss();
            });
            page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
            return page;
        };
        // After a navigation: the whole period chosen, then what the page shows. No page error or dialog on the way.
        const shown = async (page: Page, go: () => Promise<unknown>) => {
            await go();
            await page.locator('.periods').getByRole('radio', { name: T.periods.all, exact: true }).click();
            await page.locator('.periods [aria-checked="true"]', { hasText: T.periods.all }).waitFor();
            const total = await page.locator('.receipt .total').textContent();
            const notices = await page.locator('.notices li').allTextContents();
            await page.locator('.side-nav a[href="#machines"]').click();
            await page.locator('[data-screen="machines"]').waitFor();
            // each machine's name, its accounts under it
            const machines = await page.locator('.machines .list tbody th > .cut:first-child').allTextContents();
            await page.locator('.side-nav a[href="#overview"]').click();
            await page.locator('[data-screen="overview"]').waitFor();
            assert.deepEqual(problems, []);
            return { total, notices, machines };
        };

        // The data folder: two machines synced by 3.0, the page written by `report`. The tests below run in order and each
        // builds on the folder the one before left (new data, then a month removed and a 2.0 machine added), so that
        // one CLI-written folder serves them all.
        const folder = path.join(base, name, FOLDER);
        let office: Env, odd: Env;
        let claudeOffice: string;
        const fileUrl = pathToFileURL(path.join(folder, 'dashboard.html')).href;
        let server: Awaited<ReturnType<typeof serveFolder>>;

        before(async () => {
            fs.rmSync(path.join(base, name), { recursive: true, force: true });
            fs.mkdirSync(folder, { recursive: true });
            claudeOffice = transcripts(['2026-10-05', '2026-11-05'], 'a');
            office = home(folder, claudeOffice, { machine: 'OFFICE-PC' });
            odd = home(folder, transcripts(['2026-11-06'], 'b'), { machine: ODD });
            cc(office, 'sync');
            cc(odd, 'report', '--no-open');
            server = await serveFolder(folder);
            browser = await launch();
            // the totals read at rest, no count-up under way (motion.test.ts checks the motion)
            context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' });
        });
        after(async () => {
            await browser?.close();
            await server?.close();
        });

        test('file:// and a plain web server: every machine loads; the total is cc-cost daily --json\'s', async () => {
            const expected = { total: cliTotal(office), notices: [], machines: ['OFFICE-PC', ODD] };
            const page = await open();
            assert.deepEqual(await shown(page, () => page.goto(fileUrl)), expected);
            assert.deepEqual(await shown(page, () => page.goto(`${server.url}/dashboard.html`)), expected);
        });

        test('a reload shows new data, from file:// and over HTTP', async () => {
            const [local, served] = [await open(), await open()];
            const before = cliTotal(office);
            assert.equal((await shown(local, () => local.goto(fileUrl))).total, before);
            assert.equal((await shown(served, () => served.goto(`${server.url}/dashboard.html`))).total, before);
            fs.writeFileSync(path.join(claudeOffice, 'projects', 'Q--Projects-app', 'c.jsonl'),
                JSON.stringify(call('c', { timestamp: '2026-12-01T10:00:00.000Z', sessionId: 'c' }, { output_tokens: 500_000 })) + '\n');
            cc(office, 'sync');
            const now = cliTotal(office);
            assert.notEqual(now, before);
            assert.equal((await shown(local, () => local.reload())).total, now);
            assert.equal((await shown(served, () => served.reload())).total, now);
        });

        test('a missing month and a machine only in 2.0\'s form are named; the rest shows', async () => {
            const month = 'machines/OFFICE-PC/2026-10.cc-cost';
            fs.rmSync(path.join(folder, ...month.split('/')));
            const rest = cliTotal(office);
            await sync20({ syncDir: folder, machine: 'old pc', lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [transcripts(['2026-11-07'], 'o')] });
            cc(odd, 'sync'); // the index lists it
            const named = [fill(T.notice.missing, { file: month }), fill(T.notice.old, { machine: 'old pc' })];
            const page = await open();
            assert.deepEqual(await shown(page, () => page.goto(fileUrl)), { total: rest, notices: named, machines: ['OFFICE-PC', ODD] });
            // over HTTP a file left out may be a server refusing it as a script, which the page says too
            assert.deepEqual(await shown(page, () => page.goto(`${server.url}/dashboard.html`)), { total: rest, notices: [...named, T.notice.nosniff], machines: ['OFFICE-PC', ODD] });
        });

        test('SSH mode: report --no-open serves the page while it is open; closed, it says bye and the process exits by itself', posix, async (t) => {
            const bin = tempDir('cc-cost-browser-bin-');
            fs.copyFileSync(path.join(import.meta.dirname, '..', 'cli', 'fake-ssh.sh'), path.join(bin, 'ssh'));
            fs.chmodSync(path.join(bin, 'ssh'), 0o755);
            // CC_COST_DIR empty: a data folder would take the server's place
            const env = home('', transcripts(['2026-11-06', '2026-11-08'], 'r'), { machine: ODD, remote: 'pi@fake:data' },
                { PATH: bin + path.delimiter + process.env.PATH, FAKE_SSH_SERVER: tempDir('cc-cost-browser-server-') });
            const child = spawn(process.execPath, [BIN, 'report', '--no-open', '--offline'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
            try {
                const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
                let out = '';
                let err = '';
                child.stderr.on('data', (d) => (err += d));
                let timer: NodeJS.Timeout | undefined;
                const url = await new Promise<string>((resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`no address within 30 s: ${out} ${err}`)), 30_000);
                    child.stdout.on('data', (d) => {
                        out += d;
                        const m = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+\/\?serve=1/.exec(out);
                        if (m) resolve(m[0]);
                    });
                    void exited.then((code) => reject(new Error(`report exited ${code} before serving: ${out} ${err}`)));
                }).finally(() => clearTimeout(timer));
                const page = await open();
                const { total, notices, machines } = await shown(page, () => page.goto(url));
                assert.deepEqual({ total, notices, machines }, { total: cliTotal(env), notices: [], machines: [ODD] });
                // open, it keeps serving: every file was sent long ago, the heartbeat keeps it up
                await new Promise((resolve) => setTimeout(resolve, 6_000));
                assert.equal(child.exitCode, null, 'still serving while the page is open');
                pages.splice(pages.indexOf(page), 1);
                const closed = Date.now();
                await page.close();
                const code = await Promise.race([exited, new Promise((resolve) => (timer = setTimeout(resolve, 80_000, 'still running')))]);
                clearTimeout(timer);
                const took = Date.now() - closed;
                t.diagnostic(`${name}: exited ${took} ms after the page closed`);
                assert.equal(code, 0, err);
                // the "bye" the page sends on pagehide ends it after its 2 s grace (without one, the 70 s silence would);
                // all three engines fire pagehide on page.close()
                assert.ok(took < 10_000, `${took} ms after the page closed: no bye`);
            } finally {
                if (child.exitCode === null && child.signalCode === null) child.kill();
            }
        });

        test('a phone turned sideways and back (560 → 640 → 560): the strip and the period menu follow the window, the period kept; the menu by keyboard; no pricing.cc-cost asked for', async () => {
            const page = await open();
            const asked: string[] = [];
            page.on('request', (r) => asked.push(new URL(r.url()).pathname));
            await page.setViewportSize({ width: 560, height: 800 });
            await page.goto(`${server.url}/dashboard.html#overview`);
            await page.locator('[data-screen="overview"]').waitFor();
            const menu = page.locator('.more-btn');
            assert.deepEqual([await page.locator('.periods').count(), await page.locator('.side-nav').count()], [0, 0]);
            // opened from the keyboard on the chosen period; Home, then ArrowDown, then Enter picks "7 days"
            await menu.focus();
            await page.keyboard.press('Enter');
            await page.locator('.more-menu').waitFor();
            await page.keyboard.press('Home');
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
            await page.locator('.more-menu').waitFor({ state: 'detached' });
            assert.equal(await menu.textContent(), T.periods['7d']);
            assert.equal(await menu.evaluate((b) => b === document.activeElement), true);
            // Escape closes it, the focus back on the button, nothing changed
            await page.keyboard.press('Enter');
            await page.locator('.more-menu').waitFor();
            await page.keyboard.press('Escape');
            await page.locator('.more-menu').waitFor({ state: 'detached' });
            assert.equal(await menu.evaluate((b) => b === document.activeElement), true);
            // sideways: the rail and the buttons, the period kept; back: the strip and the menu
            await page.setViewportSize({ width: 640, height: 400 });
            await page.locator('.periods [aria-checked="true"]', { hasText: T.periods['7d'] }).waitFor();
            await page.locator('.side.collapsed .side-nav').waitFor();
            await page.setViewportSize({ width: 560, height: 800 });
            await page.locator('.more-btn', { hasText: T.periods['7d'] }).waitFor();
            assert.deepEqual([await page.locator('.periods').count(), await page.locator('.side-nav').count()], [0, 0]);
            // every machine's header says the folder holds no pricing.cc-cost
            assert.ok(asked.some((p) => p.endsWith('/machines/index.cc-cost')));
            assert.deepEqual(asked.filter((p) => p.endsWith('/pricing.cc-cost')), []);
            assert.deepEqual(problems, []);
        });
    });
}
