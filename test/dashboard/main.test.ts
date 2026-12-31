import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { INDEX, encode, headerPath, monthPath } from '../../src/core/files.ts';
import { T, T_LEN } from '../../src/core/types.ts';
import { start } from '../../src/dashboard/main.ts';
import { tempDir } from '../tmp.ts';

// start() on a happy-dom Window of the test's own, never GlobalRegistrator: the globals test/isolate.mjs patches
// (fetch) stay patched. With script evaluation on, happy-dom runs each data file from a folder it serves as a virtual
// server, as a browser does over HTTP; with it off (its default), every script fails to load.

const BODY = '<div id="fallback"><p lang="en">If nothing appears…</p><p lang="tr">Hiçbir şey görünmüyorsa…</p></div>';
const SITE = 'https://data.test/';

const windows: Window[] = [];
afterEach(async () => {
    for (const w of windows.splice(0)) await w.happyDOM.close();
});

function dataFolder(months: Record<string, Record<string, unknown>> = { '2026-12': {} }): string {
    const dir = tempDir('cc-cost-page-');
    const put = (file: string, value: unknown) => {
        fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), encode(file, value));
    };
    const t = Array.from({ length: T_LEN }, (_, i) => (i === T.calls ? 3 : 0));
    put(INDEX, { machines: ['mac'], old: ['legacy'] });
    put(headerPath('mac'), { schema: 4, machine: 'mac', updated: '2026-12-20T09:00:00Z', timezone: 'UTC', months: Object.keys(months) });
    for (const [m, over] of Object.entries(months))
        put(monthPath('mac', m), { rows: [{ d: `${m}-19`, p: 'api', s: 's', m: 'claude-opus-5-5', t }], hourly: [], sessions: {}, limits: [], ...over });
    return dir;
}

function page(url: string, over: { dir?: string; dark?: boolean; site?: string } = {}) {
    const win = new Window({
        url,
        settings: {
            ...(over.dir && {
                enableJavaScriptEvaluation: true,
                suppressInsecureJavaScriptEnvironmentWarning: true,
                fetch: { virtualServers: [{ url: over.site ?? SITE, directory: over.dir }] },
            }),
            device: { prefersColorScheme: over.dark ? 'dark' : 'light' },
        },
    });
    windows.push(win);
    win.document.body.innerHTML = BODY;
    return win;
}

const until = async (win: Window, ok: () => unknown) => {
    for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok(), win.document.body.innerHTML.slice(0, 300));
};
const go = (win: Window) => start(win as unknown as globalThis.Window & typeof globalThis);
const $ = (win: Window, sel: string) => win.document.querySelector(sel) as unknown as HTMLElement | null;

test('start removes the fallback line, says it is loading, then shows the data over HTTP', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    go(win);
    assert.ok(!win.document.getElementById('fallback'));
    assert.equal($(win, '.loading')!.textContent, 'Loading…');
    await until(win, () => $(win, 'aside'));
    assert.match($(win, '.data-card dd')!.getAttribute('title')!, /^mac: /);
    assert.equal($(win, '.notices li')!.textContent, 'legacy is still in the cc-cost 2.0 form. Run cc-cost 3 on it once to show it here.');
    // the scripts it added are gone again
    assert.equal(win.document.head.querySelectorAll('script').length, 0);
});

test('the machines screen names the page\'s folder, as its address names it', async () => {
    const site = `${SITE}my%20cc-cost/`;
    const win = page(`${site}dashboard.html?t=1#machines`, { dir: dataFolder(), site });
    go(win);
    await until(win, () => $(win, '.where'));
    assert.equal($(win, '.where .path')!.textContent, 'https://data.test/my cc-cost/');
    assert.equal($(win, '.where p')!.textContent, 'Served from');
});

test('an address that does not decode is shown as it is, and the page still draws', async () => {
    const site = `${SITE}100%zz/`;
    const win = page(`${site}dashboard.html#machines`, { dir: dataFolder(), site });
    go(win);
    await until(win, () => $(win, '.where'));
    assert.equal($(win, '.where .path')!.textContent, win.location.href.replace(/[#?].*$/, '').replace(/[^/]*$/, ''));
    assert.match($(win, '.where .path')!.textContent!, /%zz\/$/);
});

test('the route follows the location hash', async () => {
    const win = page(`${SITE}dashboard.html#models`, { dir: dataFolder() });
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, 'h1')!.textContent, 'Models');
    win.location.hash = '#limits';
    await until(win, () => $(win, 'h1')!.textContent === 'Limits and plans');
    assert.equal($(win, '.screen')!.dataset.screen, 'limits');
});

test('saved choices are restored and new ones saved, under 2.0\'s keys for theme and language', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    win.localStorage.setItem('cc-cost-theme', 'dark');
    win.localStorage.setItem('cc-cost-lang', 'tr');
    win.localStorage.setItem('cc-cost-side', 'collapsed');
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, '.cc')!.className, 'cc dark');
    assert.equal($(win, 'h1')!.textContent, 'Genel bakış');
    assert.equal($(win, 'aside')!.className, 'side collapsed');
    $(win, '[aria-label="Tema: Koyu"]')!.click();
    await until(win, () => win.localStorage.getItem('cc-cost-theme') === 'system');
    $(win, '[aria-label="Kenar çubuğunu genişlet"]')!.click();
    await until(win, () => win.localStorage.getItem('cc-cost-side') === 'open');
    $(win, '[aria-label="Açık"]')!.click();
    await until(win, () => win.localStorage.getItem('cc-cost-theme') === 'light');
});

// A system theme that changes when the test says so, as matchMedia's list does
function systemTheme(win: Window, dark: boolean) {
    const media = win.matchMedia.bind(win);
    const listeners: (() => void)[] = [];
    const list = { get matches() { return dark; }, addEventListener: (_: string, fn: () => void) => listeners.push(fn) };
    win.matchMedia = ((q: string) => (q === '(prefers-color-scheme: dark)' ? list : media(q))) as typeof win.matchMedia;
    return (now: boolean) => {
        dark = now;
        for (const fn of listeners) fn();
    };
}

test('the theme: the system\'s when none is saved, followed as it changes; a saved one stays', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    const change = systemTheme(win, false);
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, '.cc')!.className, 'cc');
    assert.equal($(win, '.themes [aria-checked="true"]')!.getAttribute('aria-label'), 'System');
    change(true);
    await until(win, () => $(win, '.cc')!.className === 'cc dark');
    $(win, '.themes [aria-label="Light"]')!.click();
    await until(win, () => $(win, '.cc')!.className === 'cc');
    change(false);
    change(true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal($(win, '.cc')!.className, 'cc', 'the saved choice wins');
    assert.equal(win.localStorage.getItem('cc-cost-theme'), 'light');
});

test('the view: saved as JSON of version 1 on every change, read back on load, forgotten by "Reset view"', async () => {
    const win = page(`${SITE}dashboard.html#sessions`, { dir: dataFolder() });
    go(win);
    await until(win, () => $(win, '.sorts'));
    [...win.document.querySelectorAll('.sorts button')].find((b) => b.textContent === 'Newest')!.click();
    await until(win, () => win.localStorage.getItem('cc-cost-view'));
    [...win.document.querySelectorAll('.periods button')].find((b) => b.textContent === 'All')!.click();
    await until(win, () => win.localStorage.getItem('cc-cost-view')!.includes('"all"'));
    assert.deepEqual(JSON.parse(win.localStorage.getItem('cc-cost-view')!), { v: 1, period: 'all', filters: {}, split: 'model', sessionSort: 'recent' });
    // a new page reads it
    const again = page(`${SITE}dashboard.html#sessions`, { dir: dataFolder() });
    again.localStorage.setItem('cc-cost-view', win.localStorage.getItem('cc-cost-view')!);
    go(again);
    await until(again, () => $(again, '.sorts'));
    assert.equal($(again, '.sorts [aria-pressed="true"]')!.textContent, 'Newest');
    assert.equal($(again, '.periods [aria-checked="true"]')!.textContent, 'All');
    // reset: the defaults, and nothing kept
    $(again, '.filter-btn')!.click();
    await until(again, () => $(again, '.popover-foot .reset'));
    $(again, '.popover-foot .reset')!.click();
    await until(again, () => $(again, '.periods [aria-checked="true"]')!.textContent === '30 days');
    assert.equal(again.localStorage.getItem('cc-cost-view'), null);
    assert.equal($(again, '.sorts [aria-pressed="true"]')!.textContent, 'Cost');
});

test('a saved view that does not read, or of another version, is not read', async () => {
    for (const saved of ['{ broken', JSON.stringify({ v: 2, period: 'all' }), 'null']) {
        const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
        win.localStorage.setItem('cc-cost-view', saved);
        go(win);
        await until(win, () => $(win, 'aside'));
        assert.equal($(win, '.periods [aria-checked="true"]')!.textContent, '30 days', saved);
    }
});

test('the links and version the build wrote are read once and taken out of the page; a narrow window starts with the sidebar as icons', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    const meta = win.document.createElement('meta');
    meta.setAttribute('name', 'cc-cost-version');
    meta.setAttribute('content', '3.0.0');
    win.document.head.append(meta);
    win.document.body.insertAdjacentHTML('beforeend', '<div id="about" hidden><a data-k="repo" href="https://github.com/o/cc-cost">GitHub</a> ' +
        '<a data-k="npm" href="https://www.npmjs.com/package/x">npm</a> <a data-k="home" href="https://o.example/cc-cost/">cc-cost</a> ' +
        '<a data-k="author" href="https://o.example">O. Author</a> <a data-k="profile" href="https://github.com/o">@o</a></div>');
    win.happyDOM.setViewport({ width: 820, height: 900 });
    // the page's media query, to tell it the window changed, as a browser does
    const media = win.matchMedia.bind(win);
    const lists: MediaQueryList[] = [];
    win.matchMedia = (q: string) => {
        const l = media(q);
        lists.push(l as unknown as MediaQueryList);
        return l;
    };
    go(win);
    assert.equal(!!win.document.getElementById('about'), false);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, 'aside')!.className, 'side collapsed');
    assert.equal($(win, '.brand-link')!.getAttribute('href'), '#overview');
    $(win, '[aria-label="Expand the sidebar"]')!.click();
    await until(win, () => $(win, 'aside')!.className === 'side overlay');
    assert.deepEqual([...win.document.querySelectorAll('.icon-link')].map((a) => a.getAttribute('href')),
        ['https://github.com/o/cc-cost', 'https://www.npmjs.com/package/x', 'https://o.example/cc-cost/']);
    assert.equal($(win, '.ft-name')!.textContent, 'cc-cost 3.0.0');
    assert.deepEqual([...win.document.querySelectorAll('.credit a')].map((a) => a.getAttribute('href')),
        ['https://o.example/cc-cost/', 'https://github.com/o/cc-cost', 'https://www.npmjs.com/package/x', 'https://o.example', 'https://github.com/o']);
    assert.equal($(win, '.ft-handle')!.textContent, '@o');
    assert.equal($(win, '[aria-label="O. Author\'s website"]')!.getAttribute('href'), 'https://o.example');
    // wide again: the sidebar as saved, open
    win.happyDOM.setViewport({ width: 1280, height: 900 });
    for (const l of lists) l.dispatchEvent(new win.Event('change') as unknown as Event);
    await until(win, () => $(win, 'aside')!.className === 'side');
});

test('a phone (under 600 px): the strip and the period menu, asked anew at each drawing; the period chosen is kept across', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    win.happyDOM.setViewport({ width: 390, height: 844 });
    go(win);
    await until(win, () => $(win, '.more-btn'));
    const parts = () => [...win.document.querySelectorAll('aside > *')].map((e) => e.className);
    assert.equal(!!$(win, '.periods'), false);
    assert.deepEqual(parts(), ['side-head']);
    $(win, '.more-btn')!.click();
    await until(win, () => $(win, '.more-menu'));
    [...win.document.querySelectorAll<HTMLElement>('.more-menu button')].find((b) => b.textContent === '7 days')!.click();
    await until(win, () => $(win, '.more-btn')!.textContent === '7 days');
    // turned sideways: nothing tells the page but the drawing that follows (a browser's resize of the main column; a new
    // route here), which asks again
    for (const [width, phone] of [[640, false], [560, true]] as const) {
        win.happyDOM.setViewport({ width, height: 400 });
        win.dispatchEvent(new win.Event('hashchange'));
        await until(win, () => !!$(win, '.periods') === !phone);
        assert.deepEqual(parts(), phone ? ['side-head'] : ['side-head', 'side-scroll', 'side-foot'], String(width));
        assert.equal(phone ? $(win, '.more-btn')!.textContent : $(win, '.periods [aria-checked="true"]')!.textContent, '7 days', String(width));
    }
});

test('a page without the build\'s version: the links still read, the version empty', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    win.document.body.insertAdjacentHTML('beforeend', '<div id="about" hidden><a data-k="repo" href="r">GitHub</a></div>');
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, '.side-head .version')!.textContent, 'v');
    assert.equal($(win, 'aside')!.querySelectorAll('.icon-link')[1]!.getAttribute('href'), '');
});

test('nothing saved: the system theme and the browser language', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder(), dark: true });
    Object.defineProperty(win.navigator, 'language', { value: 'tr-TR' });
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, '.cc')!.className, 'cc dark');
    assert.equal($(win, 'h1')!.textContent, 'Genel bakış');
    assert.equal($(win, 'aside')!.className, 'side');
});

test('a browser that refuses storage: defaults, and choices are not remembered', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    Object.defineProperty(win, 'localStorage', { get: () => {
        throw new Error('SecurityError');
    } });
    go(win);
    await until(win, () => $(win, 'aside'));
    assert.equal($(win, '.cc')!.className, 'cc');
    $(win, '.themes [aria-label="Dark"]')!.click();
    await until(win, () => $(win, '.cc')!.className === 'cc dark');
    [...win.document.querySelectorAll('.periods button')].find((b) => b.textContent === 'All')!.click();
    await until(win, () => $(win, '.periods [aria-checked="true"]')!.textContent === 'All');
    $(win, '.filter-btn')!.click();
    await until(win, () => $(win, '.popover-foot .reset'));
    $(win, '.popover-foot .reset')!.click();
    await until(win, () => $(win, '.periods [aria-checked="true"]')!.textContent === '30 days');
});

test('from a folder, when no data file loads: what to do, and a retry that loads again', async () => {
    const win = page('file:///Users/me/cc-cost/dashboard.html');
    go(win);
    await until(win, () => $(win, '.failed'));
    assert.equal($(win, '.failed p')!.textContent,
        'If the system asked, allow the browser to read this folder, then reload. If nothing changes, run cc-cost report --serve.');
    $(win, '.failed button')!.click();
    assert.equal($(win, '.loading')!.textContent, 'Loading…');
    await until(win, () => $(win, '.failed'));
});

test('over HTTP, when no data file loads: the nosniff hint', async () => {
    const win = page(`${SITE}dashboard.html`);
    go(win);
    await until(win, () => $(win, '.failed'));
    assert.match($(win, '.failed p')!.textContent!, /nosniff/);
});

test('an error while loading never leaves the loading line up: the failed state names it, and a retry starts over', async () => {
    // a session note that is not an object passes the months' shape check and breaks joining them
    const first = { s: { p: 'api', first: '2026-11-19T10:00:00Z', last: '2026-11-19T11:00:00Z' } };
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder({ '2026-11': { sessions: first }, '2026-12': { sessions: { s: null } } }) });
    go(win);
    await until(win, () => $(win, '.failed'));
    assert.ok(!$(win, '.loading'));
    assert.match($(win, '.failed .load-error')!.textContent!, /^TypeError: /);
    assert.equal($(win, '.failed')!.getAttribute('role'), 'alert');
    $(win, '.failed button')!.click();
    assert.ok(!$(win, '.load-error'));
    assert.ok($(win, '.loading'));
    await until(win, () => $(win, '.load-error'));
});

test('an error while drawing the data shows the failed state, not a half-drawn page', async () => {
    // projects that are not names pass the month's shape check and break the filter lists
    const t = Array.from({ length: T_LEN }, () => 0);
    const row = (p: number) => ({ d: '2026-12-19', p, s: 's', m: 'claude-opus-5-5', t });
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder({ '2026-12': { rows: [row(5), row(6)] } }) });
    go(win);
    await until(win, () => $(win, '.failed'));
    assert.match($(win, '.failed .load-error')!.textContent!, /^TypeError: /);
    assert.ok(!$(win, 'aside'));
});

test('the daily chart is drawn at its box\'s width, measured after drawing and again when the main column resizes', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    // happy-dom lays nothing out (every box is 0 wide) and its ResizeObserver never calls back
    let box = 720;
    Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList.contains('daily') ? box : 0; } });
    const observed: unknown[] = [];
    let resized = () => {};
    (win as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(cb: () => void) {
            resized = cb;
        }
        observe(el: unknown) {
            observed.push(el);
        }
    };
    go(win);
    await until(win, () => $(win, '.daily'));
    assert.equal($(win, '.daily svg')!.getAttribute('width'), '720');
    assert.ok(observed.includes(win.document.querySelector('.main')));
    box = 512;
    resized();
    // in the next frame
    await until(win, () => $(win, '.daily svg')!.getAttribute('width') === '512');
    // on another screen there is no chart to measure
    win.location.hash = '#models';
    await until(win, () => !$(win, '.daily'));
    resized();
    await new Promise((r) => win.requestAnimationFrame(r));
    assert.ok(!$(win, '.daily'));
});

test('while the docked sidebar\'s width slides the chart is not redrawn; it is fitted once at the end, or 260 ms after the start', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    let box = 720;
    Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList.contains('daily') ? box : 0; } });
    let resized = () => {};
    (win as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(cb: () => void) {
            resized = cb;
        }
        observe() {}
    };
    go(win);
    await until(win, () => $(win, '.daily'));
    const width = () => $(win, '.daily svg')!.getAttribute('width');
    const frame = () => new Promise((r) => win.requestAnimationFrame(r));
    const fire = (type: string, el: Element, property = 'width') => {
        const e = new win.Event(type, { bubbles: true });
        Object.defineProperty(e, 'propertyName', { value: property });
        el.dispatchEvent(e);
    };
    const side = $(win, 'aside')!;
    // an account's colour, or the sidebar's padding: no slide, the resize is drawn
    fire('transitionrun', $(win, '.acct')!, 'background-color');
    fire('transitionrun', side, 'padding-left');
    box = 600;
    resized();
    await frame();
    assert.equal(width(), '600');
    // the width slides: the frames draw nothing, its end fits once
    fire('transitionrun', side);
    box = 500;
    resized();
    await frame();
    assert.equal(width(), '600');
    fire('transitionend', side);
    assert.equal(width(), '500');
    // an end that never comes: fitted 260 ms after the start
    fire('transitionrun', side);
    box = 400;
    resized();
    await frame();
    assert.equal(width(), '500');
    // however late a busy machine runs the timer
    for (let i = 0; i < 150 && width() !== '400'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(width(), '400');
    // a slide cancelled ends too
    fire('transitionrun', side);
    box = 300;
    fire('transitioncancel', side);
    assert.equal(width(), '300');
});

test('served by report (?serve=1): "alive" every 5 s while open, "bye" as the page goes; a fetch that fails is let go; not otherwise', async () => {
    for (const served of [true, false]) {
        const win = page(`${SITE}dashboard.html${served ? '?serve=1' : ''}`, { dir: dataFolder() });
        const intervals: [() => void, number | undefined][] = [];
        const realInterval = win.setInterval.bind(win);
        win.setInterval = ((fn: () => void, ms?: number) => (intervals.push([fn, ms]), 0)) as typeof win.setInterval;
        const beacons: string[] = [];
        Object.defineProperty(win.navigator, 'sendBeacon', { value: (url: string) => (beacons.push(url), true) });
        go(win);
        await until(win, () => $(win, 'aside'));
        win.setInterval = realInterval;
        const asked: string[] = [];
        win.fetch = ((url: string, init?: RequestInit) => {
            asked.push(`${url} ${init?.cache}`);
            return asked.length === 1 ? Promise.resolve(new win.Response(null, { status: 204 })) : Promise.reject(new TypeError('Failed to fetch'));
        }) as unknown as typeof win.fetch;
        for (const [fn] of intervals) fn();
        for (const [fn] of intervals) fn();
        await new Promise((r) => setTimeout(r, 5));
        win.dispatchEvent(new win.Event('pagehide'));
        assert.deepEqual([intervals.map(([, ms]) => ms), asked, beacons],
            served ? [[5_000], ['alive no-store', 'alive no-store'], ['bye']] : [[], [], []], String(served));
    }
});

test('the first drawing with data lays the overview out for the window: wide on a wide one, narrow on a narrow one, never the other first', async () => {
    for (const [windowWidth, screen, want] of [[1440, 1096, 'ov-row'], [820, 676, 'ov-row narrow'], [390, 358, 'ov-row narrow']] as const) {
        const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
        if (windowWidth < 1024) win.happyDOM.setViewport({ width: windowWidth, height: 900 });
        // happy-dom lays nothing out: the window's width, and the screen's once it is drawn
        Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', {
            configurable: true,
            get() {
                return this.tagName === 'HTML' ? windowWidth : this.classList.contains('screen') ? screen : 0;
            },
        });
        const seen = new Set<string>();
        // every class an .ov-row had, the ones it changed from included
        new win.MutationObserver((records) => {
            for (const r of records) if (r.type === 'attributes' && (r.target as unknown as Element).matches?.('.ov-row')) seen.add(r.oldValue ?? '');
            for (const e of win.document.querySelectorAll('.ov-row')) seen.add(e.className);
        }).observe(win.document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        go(win);
        await until(win, () => $(win, '.ov-row'));
        await new Promise((r) => setTimeout(r, 10));
        assert.deepEqual([...seen], [want], String(windowWidth));
    }
});

// A stand-in startViewTransition (happy-dom has none) that runs the update and ends at once; what <html> said then
function viewTransitions(win: Window) {
    const seen: (string | undefined)[] = [];
    (win.document as unknown as { startViewTransition: unknown }).startViewTransition = (update: () => Promise<void> | void) => {
        seen.push(win.document.documentElement.dataset.motion);
        const updateCallbackDone = Promise.resolve().then(update);
        return { updateCallbackDone, ready: updateCallbackDone, finished: updateCallbackDone, skipTransition: () => {} };
    };
    return seen;
}

test('another screen is a transition from the top of the page; a load, a redraw or the theme\'s system change is not', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    const change = systemTheme(win, false);
    const seen = viewTransitions(win);
    const scrolled: [number, number][] = [];
    win.scrollTo = ((x: number, y: number) => void scrolled.push([x, y])) as typeof win.scrollTo;
    go(win);
    await until(win, () => $(win, 'aside'));
    change(true);
    await until(win, () => $(win, '.cc')!.className === 'cc dark');
    assert.deepEqual([seen, scrolled], [[], []]);
    // an address naming the screen shown: drawn as it is, no transition, no scroll
    win.location.hash = '#overview';
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([seen, scrolled], [[], []]);
    win.location.hash = '#models';
    await until(win, () => $(win, 'h1')!.textContent === 'Models');
    assert.deepEqual([seen, scrolled], [['screen'], [[0, 0]]]);
    await until(win, () => !win.document.documentElement.hasAttribute('data-motion'));
});

// The page with its chart measured (happy-dom lays nothing out) and the 1400 ms that end the first opening held for the
// test to run
function measured(win: Window) {
    Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList.contains('daily') ? 720 : 0; } });
    const held: (() => void)[] = [];
    const timeout = win.setTimeout.bind(win);
    win.setTimeout = ((fn: () => void, ms?: number) => (ms === 1400 ? held.push(fn) : timeout(fn, ms))) as typeof win.setTimeout;
    return held;
}
const intro = (win: Window) => !!$(win, '.daily.intro');

test('the first opening: the bars rise and the total counts up on the overview\'s first drawing with its chart, then never again in the page\'s life', async () => {
    const win = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    const held = measured(win);
    go(win);
    await until(win, () => $(win, '.daily svg'));
    assert.equal(intro(win), true);
    assert.ok($(win, '.receipt .total [aria-hidden="true"]'));
    assert.equal(held.length, 1);
    held[0]!();
    await until(win, () => !intro(win));
    // back to the overview from another screen: as it is
    win.location.hash = '#models';
    await until(win, () => $(win, 'h1')!.textContent === 'Models');
    win.location.hash = '#overview';
    await until(win, () => $(win, '.daily svg'));
    assert.deepEqual([intro(win), !!$(win, '.receipt .total [aria-hidden="true"]'), held.length], [false, false, 1]);
});

test('no first opening when the page opens on another screen, after a failed load, or under reduced motion', async () => {
    const elsewhere = page(`${SITE}dashboard.html#models`, { dir: dataFolder() });
    measured(elsewhere);
    go(elsewhere);
    await until(elsewhere, () => $(elsewhere, 'h1')?.textContent === 'Models');
    elsewhere.location.hash = '#overview';
    await until(elsewhere, () => $(elsewhere, '.daily svg'));
    assert.equal(intro(elsewhere), false);

    // the index missing at first: the load fails; back for the retry, which loads, it is over
    const dir = dataFolder();
    fs.renameSync(path.join(dir, INDEX), path.join(dir, 'away'));
    const failed = page(`${SITE}dashboard.html`, { dir });
    measured(failed);
    go(failed);
    await until(failed, () => $(failed, '.failed'));
    fs.renameSync(path.join(dir, 'away'), path.join(dir, INDEX));
    $(failed, '.failed button')!.click();
    await until(failed, () => $(failed, '.daily svg'));
    assert.equal(intro(failed), false);

    const reduced = page(`${SITE}dashboard.html`, { dir: dataFolder() });
    const media = reduced.matchMedia.bind(reduced);
    reduced.matchMedia = ((q: string) => (q === '(prefers-reduced-motion: reduce)' ? { matches: true, addEventListener: () => {} } : media(q))) as typeof reduced.matchMedia;
    const held = measured(reduced);
    go(reduced);
    await until(reduced, () => $(reduced, '.daily svg'));
    assert.deepEqual([intro(reduced), !!$(reduced, '.receipt .total [aria-hidden="true"]'), held.length], [false, false, 0]);
});
