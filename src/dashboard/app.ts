// The page's root: the loading and failed states, then the sidebar, the screen's header, the notices, the screen and
// the credit. Everything a test cannot give a component comes in as props: the time, the time zone, the saved choices,
// whether the system is dark.
import { h, type ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { accountLabel } from '../core/aggregate.ts';
import { coverage, PERIODS, select, SPLITS, viewData, type Filters, type Named, type Period, type SessionSort, type Split, type ViewData } from '../core/view.ts';
import { DIMS, optionsOf } from './filters.ts';
import { COMPACT, Header, scopeText } from './header.ts';
import { textsOf, fill, type Lang, type Texts } from './i18n.ts';
import type { Loaded } from './load.ts';
import type { Motion } from './motion.ts';
import { Notices } from './notices.ts';
import { Attribution } from './screens/attribution.ts';
import { Limits } from './screens/limits.ts';
import { Machines } from './screens/machines.ts';
import { Models } from './screens/models.ts';
import { Overview } from './screens/overview.ts';
import { Projects } from './screens/projects.ts';
import { Sessions, SORTS } from './screens/sessions.ts';
import { GITHUB, NPM, SCREENS, Sidebar, WEBSITE, away, logo, type About, type Screen, type ThemePref } from './sidebar.ts';

export type Pref = 'theme' | 'lang' | 'side' | 'view' | 'notices';

// The screen a location hash names, the overview for any other
export const screenOf = (hash: string): Screen => (SCREENS as readonly string[]).includes(hash.slice(1)) ? (hash.slice(1) as Screen) : 'overview';

// The choices the page keeps in the browser (main.ts stores them as JSON, with `v: 1`)
export interface View {
    period: Period;
    filters: Filters; // the account among them
    split: Split;
    sessionSort: SessionSort;
}
export const DEFAULT_VIEW: View = { period: '30d', filters: {}, split: 'model', sessionSort: 'cost' };

const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

// A saved view as this data can show it: what it no longer has is dropped (a machine, project or model not in the data,
// an account not in it, a period not in the list), and a range is kept to the days recorded
export function viewOf(saved: unknown, data: ViewData): View {
    const o = (saved ?? {}) as Partial<Record<keyof View, unknown>>;
    const f = (o.filters ?? {}) as Record<string, unknown>;
    const options = optionsOf(data);
    const filters: Filters = {};
    for (const dim of DIMS) {
        const kept = Array.isArray(f[dim]) ? (f[dim] as unknown[]).filter((v): v is string => options[dim].includes(v as string)) : [];
        if (kept.length) filters[dim] = kept;
    }
    if (data.rows.some((r) => r.account === f.account)) filters.account = f.account as string;
    let period: Period = PERIODS.includes(o.period as Named) ? (o.period as Named) : DEFAULT_VIEW.period;
    const r = o.period as { from?: unknown; to?: unknown } | undefined;
    const c = coverage(data);
    if (r && typeof r === 'object' && isDay(r.from) && isDay(r.to) && c) {
        const from = r.from < c.first ? c.first : r.from, to = r.to > c.last ? c.last : r.to;
        if (from <= to) period = { from, to };
    }
    return {
        period, filters,
        split: SPLITS.includes(o.split as Split) ? (o.split as Split) : DEFAULT_VIEW.split,
        sessionSort: SORTS.includes(o.sessionSort as SessionSort) ? (o.sessionSort as SessionSort) : DEFAULT_VIEW.sessionSort,
    };
}

export interface AppProps {
    loaded?: Loaded; // none while loading
    error?: string; // what went wrong while loading or drawing, named in the failed state
    http: boolean;
    folder: string; // where the page was opened from: its folder, or its address when served
    now: Date;
    timezone: string;
    route: Screen;
    lang: Lang; // the saved language, else the browser's
    themePref: ThemePref; // the saved theme, else the system's
    systemDark: boolean; // whether the system's theme is dark, now
    collapsed: boolean; // the sidebar, as saved
    narrow: boolean; // a window too narrow for the open sidebar beside the screen
    phone: boolean; // a window under 600 px: the sidebar a strip above the screen, the periods one menu
    about?: About; // the links and version the build wrote into the page
    width: number; // the daily chart's, as the page measured it
    room: number; // the screen's, as the page measured it
    initial?: unknown; // the view saved in the browser, as it was read
    hiddenNotices?: string; // the notices hidden in the browser, by their key (notices.ts)
    intro?: boolean; // the page's first opening: the overview's bars rise and its total counts up
    motion: Motion; // the page's transitions (motion.ts)
    save(key: Pref, value: string): void;
    saveView(view: View | undefined): void; // none: forget it
    retry(): void;
}

// A task: Preact has drawn the state set before it, so a transition captures the new page, or the fade (motion.ts)
// starts on it
const drawn = () => new Promise<void>((resolve) => setTimeout(resolve));

export function App(p: AppProps) {
    const [lang, setLang] = useState(p.lang);
    const [themePref, setThemePref] = useState(p.themePref);
    const [collapsed, setCollapsed] = useState(p.collapsed);
    const [hiddenNotices, setHiddenNotices] = useState(p.hiddenNotices);
    // on a narrow window the sidebar is icons, opened over the screen until it is closed or another screen is picked
    // (it holds the screen it was opened on, and forgets it once the route changes); the saved choice is for wide windows
    const [openOn, setOpenOn] = useState<Screen>();
    const overlay = p.narrow && openOn === p.route;
    if (openOn && openOn !== p.route) setOpenOn(undefined);
    // the view as saved, then as changed; read against the data each time, so what the data lacks is dropped
    const [saved, setSaved] = useState<unknown>(p.initial);
    const { loaded } = p;
    const data = useMemo(() => loaded && viewData(loaded.snaps, loaded.prices), [loaded]);
    const t = textsOf(lang);
    const dark = themePref === 'dark' || (themePref === 'system' && p.systemDark);
    const root = (...children: ComponentChildren[]) => h('div', { class: `cc${dark ? ' dark' : ''}`, lang }, ...children);

    if (!loaded || !data) return root(h('p', { class: 'loading', role: 'status' }, t.loading));
    if (loaded.failed)
        return root(h('main', { class: 'failed', role: 'alert' },
            h('h1', null, t.failed),
            h('p', null, p.http ? t.failedHttp : t.failedFolder),
            p.error && h('p', { class: 'load-error mono' }, p.error),
            h('button', { type: 'button', onClick: p.retry }, t.retry)));

    const view = viewOf(saved, data);
    // in place (motion.ts), from the view as it is by then: a change made while a transition runs builds on it
    const change = (over: Partial<View> | ((now: View) => Partial<View>)) => p.motion('change', async () => {
        setSaved((prev: unknown) => {
            // saved from inside the updater, which Preact calls once, when it is set: the view saved is the one returned
            const now = viewOf(prev, data);
            const next = { ...now, ...(typeof over === 'function' ? over(now) : over) };
            p.saveView(next);
            return next;
        });
        await drawn();
    });
    const { filters } = view;
    const sel = select(data, view.period, filters, p.now, p.timezone);
    const account = filters.account && (data.accounts.get(filters.account)?.label ?? accountLabel(filters.account));
    const { about } = p;
    return root(
        h(Sidebar, {
            t, lang, route: p.route, collapsed: p.narrow ? !overlay : collapsed, overlay, phone: p.phone, theme: themePref, account: filters.account, about,
            sel: select(data, view.period, { ...filters, account: undefined }, p.now, p.timezone),
            // on a narrow window the sidebar slides over the page (style.css)
            onCollapse: (c) => {
                if (p.narrow) return setOpenOn(c ? undefined : p.route);
                // the docked sidebar slides to its new width (style.css; main.ts fits the page once it has)
                setCollapsed(c);
                p.save('side', c ? 'collapsed' : 'open');
            },
            onAccount: (id) => change((now) => ({ filters: { ...now.filters, account: now.filters.account === id ? undefined : id } })),
            onTheme: (next) => p.motion('theme', async () => {
                setThemePref(next);
                p.save('theme', next);
                await drawn();
            }),
            onLang: (next) => {
                setLang(next);
                p.save('lang', next);
            },
        }),
        h('main', { class: 'main' },
            h(Header, {
                t, lang, title: t.screens[p.route], scope: scopeText(t, lang, sel, account),
                period: view.period, since: sel.since, until: sel.until, today: sel.today, bounds: coverage(data), compact: p.room < COMPACT, phone: p.phone, onPeriod: (period) => change({ period }),
                filters, options: optionsOf(data), onFilters: (update) => change((now) => ({ filters: update(now.filters) })),
                onReset: () => p.motion('change', async () => {
                    setSaved(undefined);
                    p.saveView(undefined);
                    await drawn();
                }),
            }),
            h(Notices, { t, loaded, http: p.http, hidden: hiddenNotices, onHide: (key) => {
                setHiddenNotices(key);
                p.save('notices', key);
            } }),
            h('section', { class: 'screen', 'data-screen': p.route },
                p.route === 'overview' && h(Overview, { t, lang, dark, width: p.width, room: p.room, sel, split: view.split, intro: p.intro, onSplit: (split) => change({ split }) }),
                p.route === 'models' && h(Models, { t, lang, dark, sel }),
                p.route === 'projects' && h(Projects, { t, lang, dark, sel }),
                p.route === 'sessions' && h(Sessions, { t, lang, sel, sort: view.sessionSort, onSort: (sessionSort) => change({ sessionSort }) }),
                p.route === 'attribution' && h(Attribution, { t, sel }),
                p.route === 'machines' && h(Machines, { t, lang, sel, status: loaded, http: p.http, folder: p.folder }),
                p.route === 'limits' && h(Limits, { t, lang, sel })),
            h(Credit, { t, about })));
}

// The credit, at the bottom of every screen: the logo, the name (to the website) and the version; the repository, the
// package, the author's website and GitHub profile; a line of thanks; that the page is not Anthropic's. A page built
// without the links has the last two lines only.
function Credit({ t, about }: { t: Texts; about?: About }) {
    return h('footer', { class: 'credit' },
        about && [
            h('p', { class: 'ft-name' }, logo(24), h('span', null, h('a', away(about.home), 'cc-cost'), ' ', about.version)),
            h('p', { class: 'ft-links' },
                [[about.repo, t.github, GITHUB], [about.npm, t.npm, NPM], [about.author, fill(t.authorSite, { name: about.authorName }), WEBSITE]].map(([href, label, icon]) =>
                    h('a', { ...away(href as string), class: 'ft-icon', 'aria-label': label, title: label }, icon)),
                h('a', { ...away(about.profile), class: 'ft-handle' }, about.handle)),
        ],
        h('p', { class: 'ft-love' }, t.love),
        h('p', { class: 'ft-legal' }, t.legal));
}
