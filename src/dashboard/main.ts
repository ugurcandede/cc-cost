// The page. start() is the one place that reads the browser: the address, the saved choices, the system theme and its
// changes, the browser's language, the clock. It renders into the window it is given and has no effect on import, so
// tests pass a happy-dom window; entry.ts passes the real one.
import { h, render } from 'preact';
import { App, screenOf, type Pref, type View } from './app.ts';
import { pickLang } from './i18n.ts';
import { failedLoad, loadData, type Loaded } from './load.ts';
import { makeMotion } from './motion.ts';
import { THEMES, type Screen, type ThemePref } from './sidebar.ts';

// 2.0's keys for theme and language, so a choice made on the old page stays
const KEYS: Record<Pref, string> = { theme: 'cc-cost-theme', lang: 'cc-cost-lang', side: 'cc-cost-side', view: 'cc-cost-view', notices: 'cc-cost-notices' };

export function start(win: Window & typeof globalThis): void {
    const doc = win.document;
    // the plain-text line index.html shows when this script never runs
    doc.getElementById('fallback')?.remove();
    const http = /^https?:$/.test(win.location.protocol);
    // A browser may refuse storage (a sandboxed or private window): the page then does not remember
    const read = (key: Pref) => {
        try {
            return win.localStorage.getItem(KEYS[key]);
        } catch {
            return null;
        }
    };
    const save = (key: Pref, value: string) => {
        try {
            win.localStorage.setItem(KEYS[key], value);
        } catch {
            // not remembered
        }
    };
    // the view, as JSON of its version 1; one that does not parse, or of another version, is not read
    let initial: unknown;
    try {
        const v = JSON.parse(read('view') ?? '') as { v?: unknown } | null;
        if (v?.v === 1) initial = v;
    } catch {
        // nothing saved, or nothing that reads
    }
    const saveView = (view: View | undefined) => {
        if (view) return save('view', JSON.stringify({ v: 1, ...view }));
        try {
            win.localStorage.removeItem(KEYS.view);
        } catch {
            // not remembered
        }
    };
    const theme = read('theme');
    // the system's theme, followed as it changes
    const dark = win.matchMedia('(prefers-color-scheme: dark)');
    // the links and version scripts/build.mjs wrote into the page, read once and taken out of it
    const box = doc.getElementById('about');
    const link = (k: string) => box?.querySelector(`a[data-k="${k}"]`);
    const href = (k: string) => link(k)?.getAttribute('href') ?? '';
    const about = box ? {
        version: doc.querySelector('meta[name="cc-cost-version"]')?.getAttribute('content') ?? '',
        repo: href('repo'), npm: href('npm'), home: href('home'), author: href('author'), authorName: link('author')?.textContent ?? '',
        profile: href('profile'), handle: link('profile')?.textContent ?? '',
    } : undefined;
    box?.remove();
    // below this the open sidebar would leave the screen too little room. Asked anew at each drawing, a workaround for
    // WebKit as Playwright drives it, which neither updates a kept list's matches nor fires its change on a resize: the
    // drawing a resize brings (fit, below) then still sees the window as it is. Whether Safari needs it is unverified.
    const NARROW = '(max-width: 1023px)';
    const narrow = win.matchMedia(NARROW);
    // a phone: the sidebar a strip across the top, the periods one menu (style.css). Asked at each drawing too, and with
    // no change listener: crossing it resizes the main column, which the observer below draws again for
    const PHONE = '(max-width: 599px)';
    // the page's folder, as the address names it
    const address = win.location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
    let folder = address;
    try {
        folder = decodeURIComponent(address);
    } catch {
        // an address that does not decode is shown as it is
    }
    const prefs = {
        http, folder, save, saveView, initial, retry: load,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        lang: pickLang(read('lang'), win.navigator.language),
        themePref: THEMES.includes(theme as ThemePref) ? (theme as ThemePref) : 'system' as const,
        collapsed: read('side') === 'collapsed',
        hiddenNotices: read('notices') ?? undefined,
        about,
    };
    // the transitions of this page's user changes; a load, a resize or a redraw never has one
    const motion = makeMotion(win);
    // The first opening (style.css, screens/overview.ts): the daily bars rise and the total counts up, once a page load,
    // not under reduced motion. It ends at a failed load, at a first drawing with data on another screen, or 1400 ms
    // after the overview is first drawn with its chart's width (both animations start on that drawing); never again.
    let intro = !win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let ending = false;
    let route: Screen | undefined; // the screen last drawn
    let now = new Date();
    let loaded: Loaded | undefined;
    let error: string | undefined;
    let width = 0;
    let room = 0;
    // The daily chart is drawn at its box's width, and the overview laid out for the screen's: measured after each
    // drawing, and again whenever the main column resizes (the window, or the sidebar folding)
    const fit = () => {
        const w = doc.querySelector<HTMLElement>('.daily')?.clientWidth ?? width;
        const r = doc.querySelector<HTMLElement>('.screen')?.clientWidth ?? room;
        if (w !== width || r !== room) {
            width = w;
            room = r;
            draw();
        }
    };
    // While the docked sidebar's width slides (style.css), the main column resizes every frame: the page is fitted once,
    // when the slide ends (or 260 ms after it began, should its end never come), not at each frame
    let sliding: ReturnType<typeof setTimeout> | undefined;
    const slid = () => {
        win.clearTimeout(sliding);
        sliding = undefined;
        fit();
    };
    const slide = (e: TransitionEvent) => (e.target as Element).matches('.side') && e.propertyName === 'width';
    doc.addEventListener('transitionrun', (e) => {
        if (!slide(e)) return;
        win.clearTimeout(sliding);
        sliding = win.setTimeout(slid, 260);
    });
    for (const end of ['transitionend', 'transitioncancel'] as const) doc.addEventListener(end, (e) => slide(e) && slid());
    // in the next frame: a drawing that resizes the main column inside the observer's callback is a loop the browser
    // reports as an error (WebKit: "ResizeObserver loop completed with undelivered notifications")
    const resized = new win.ResizeObserver(() => win.requestAnimationFrame(() => sliding === undefined && fit()));
    const draw = () => {
        // the first drawing of a screen has no screen to measure yet: the window less the sidebar (272 px open, 72 as
        // icons; on a phone a strip above) and the main column's padding (style.css), so the overview is laid out right
        // from the start
        const isNarrow = win.matchMedia(NARROW).matches;
        const phone = win.matchMedia(PHONE).matches;
        if (!doc.querySelector('.screen')) room = Math.max(0, doc.documentElement.clientWidth - (phone ? 32 : (isNarrow || prefs.collapsed ? 72 : 272) + 72));
        route = screenOf(win.location.hash);
        render(h(App, { ...prefs, narrow: isNarrow, phone, systemDark: dark.matches, now, loaded, error, width, room, route, intro, motion }), doc.body);
        if (intro && loaded && (loaded.failed || route !== 'overview')) intro = false;
        else if (intro && loaded && width && !ending) {
            ending = true;
            win.setTimeout(() => {
                intro = false;
                draw();
            }, 1400);
        }
        fit();
        const main = doc.querySelector('.main');
        if (main) resized.observe(main);
    };
    // Whatever goes wrong while loading or drawing the data, the page never stays on its loading line: it shows the
    // failed state, with the error named
    const fail = (e: unknown) => {
        error = String(e);
        loaded = failedLoad(now);
        // a render that threw leaves its tree half made
        render(null, doc.body);
        draw();
    };

    const addScript = (src: string) => new Promise<void>((resolve, reject) => {
        const script = doc.createElement('script');
        script.src = src;
        script.onload = () => {
            script.remove();
            resolve();
        };
        script.onerror = () => {
            script.remove();
            reject(new Error(src));
        };
        doc.head.append(script);
    });
    function load() {
        now = new Date();
        loaded = undefined;
        error = undefined;
        draw();
        loadData({ base: win.location.href, http, now, win, addScript }).then((l) => {
            loaded = l;
            draw();
        }).catch(fail);
    }
    // Served by `report` (cli/serve.ts): it keeps serving while the page says it is open, and ends once it closes
    if (new URLSearchParams(win.location.search).get('serve') === '1') {
        win.setInterval(() => void win.fetch('alive', { cache: 'no-store' }).catch(() => {}), 5_000);
        win.addEventListener('pagehide', () => win.navigator.sendBeacon('bye'));
    }
    // another screen: from the top of the page, set inside the transition so the old page is captured where it was; an
    // address that names the same screen (# and #overview) is drawn as it is
    win.addEventListener('hashchange', () => screenOf(win.location.hash) === route ? draw() : motion('screen', () => {
        win.scrollTo(0, 0);
        draw();
    }));
    narrow.addEventListener('change', draw);
    dark.addEventListener('change', draw);
    load();
}
