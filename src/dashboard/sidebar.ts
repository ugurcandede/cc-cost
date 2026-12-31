// The sidebar (prototype Side.dc.html, its foot as the owner's mock A1): the screens; the account choice with each
// account's plan multiple, cost and share; at the bottom the data card (the last sync, the prices in use, the days the
// records cover), the theme and the language, and the links the build wrote into the page. It collapses to icons and
// is pinned to the window; on a narrow window it starts as icons and opens over the page; on a phone, folded, it is a
// strip of the logo and its button.
import { h, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { byCost, groupBy, localClock, totals } from '../core/aggregate.ts';
import { PLAN_NAMES, isBetaPlan } from '../core/plans.ts';
import { sourceName } from '../core/pricing.ts';
import { STALE, accountPlan, coverage, planFigures, shiftDay, type Selection } from '../core/view.ts';
import { LANGS } from '../i18n/index.ts';
import { pct, shortDay, shortRange, times, usd } from './format.ts';
import { CLOCK, Radios, pad, useMenu, withNode } from './parts.ts';
import { LANG_LIST, count, fill, langName, type Lang, type Texts } from './i18n.ts';

export const SCREENS = ['overview', 'models', 'projects', 'sessions', 'attribution', 'machines', 'limits'] as const;
export type Screen = (typeof SCREENS)[number];
// The theme chosen: light, dark, or the system's
export type ThemePref = 'light' | 'dark' | 'system';
export const THEMES: ThemePref[] = ['light', 'dark', 'system'];

const ICONS: Record<Screen, string> = {
    overview: 'M4 13h6V4H4zM14 20h6V11h-6zM4 20h6v-3H4zM14 7h6V4h-6z',
    models: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z',
    projects: 'M3 7h7l2 2h9v10H3z',
    sessions: 'M4 6h16M4 12h16M4 18h10',
    attribution: 'M7 7a3 3 0 1 0 0 .1M17 17a3 3 0 1 0 0 .1M9 9l6 6',
    machines: 'M4 5h16v11H4zM9 20h6',
    limits: CLOCK,
};

const svg = (size: number, ...paths: string[]) =>
    h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
        paths.map((d) => h('path', { d })));
// The mock's thinner icons: the themes, the language, the website
const line = (size: number, ...paths: string[]) =>
    h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
        paths.map((d) => h('path', { d })));

// the sidebar's at 28 px, the credit's at 24
export const logo = (size: number) => h('svg', { viewBox: '0 0 120 120', width: size, height: size, 'aria-hidden': 'true' },
    h('rect', { width: 120, height: 120, rx: 28, fill: '#D97757' }),
    h('path', { fill: '#fff', d: 'M40 24H80Q86 24 86 30V96L81.67 91L77.33 96L73 91L68.67 96L64.33 91L60 96L55.67 91L51.33 96L47 91L42.67 96L38.33 91L34 96V30Q34 24 40 24Z' }),
    h('rect', { x: 42, y: 62, width: 8, height: 18, rx: 2, fill: '#D97757' }),
    h('rect', { x: 56, y: 50, width: 8, height: 30, rx: 2, fill: '#D97757' }),
    h('rect', { x: 70, y: 36, width: 8, height: 44, rx: 2, fill: '#D97757' }));

// GitHub mark from Octicons (MIT), npm mark from Simple Icons (CC0), as on the 2.0 page; the credit shows them too
export const GITHUB = h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d: 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z' }));
export const NPM = h('svg', { viewBox: '0 0 24 24', width: 15, height: 15, 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d: 'M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z' }));
export const WEBSITE = line(16, 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5');
const GLOBE = (size: number) => h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': 'true' },
    h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z' }));
const THEME_ICONS: Record<ThemePref, () => ComponentChildren> = {
    light: () => h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
        h('circle', { cx: 12, cy: 12, r: 4 }), h('path', { d: 'M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' })),
    dark: () => line(16, 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'),
    system: () => line(16, 'M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 20h8M12 16v4'),
};

// The links and version scripts/build.mjs writes into the page from package.json
export interface About {
    version: string;
    repo: string;
    npm: string;
    home: string; // the website
    author: string; // the author's page
    authorName: string;
    profile: string; // the author's GitHub profile
    handle: string; // @ and the author's GitHub name
}
// A row's parts with a dot between, each kept on one line: a long row breaks only between them
const joined = (parts: string[]) => parts.flatMap((x, i) => [i ? ' · ' : '', h('span', { class: 'part' }, x)]);

// out of the page, in a tab of its own, telling the site nothing about it
export const away = (href: string) => ({ href, target: '_blank', rel: 'noopener noreferrer' });

// a plan's monthly price, as the terminal writes it: whole dollars without cents
const price = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });

export interface Choice {
    id?: string; // none: every account
    name: string;
    plan: string;
    beta: boolean;
    multiple: string;
    cost: string; // its cost and share of the choice; for every account, the total
    folder?: string; // the Claude Code folder it was read from
}

// An account's plan and what it costs a month, as the account list shows it
export function planLine(t: Texts, sel: Selection, id: string) {
    const { plan, price: monthly } = accountPlan(id, sel.data.accounts, sel.data.plan);
    return {
        plan: monthly === undefined ? t.noPlan : plan === 'free' ? t.sponsored : fill(t.planPrice, { plan: PLAN_NAMES[plan!] ?? plan ?? '–', price: price(monthly) }),
        // as `cc-cost accounts` marks it (cli/accounts.ts): a Team seat's price is a guess unless the user gave their own
        beta: isBetaPlan(plan) && sel.data.accounts.get(id)?.price === undefined,
    };
}

// Every account in the data, by id, with its plan, its multiple, its cost and its share over the period and filters;
// "all accounts" first, with what the paid plans cost together and the total
export function accountChoices(t: Texts, sel: Selection): Choice[] {
    const { data } = sel;
    const figures = planFigures(sel.rows, sel.limits, { timezone: sel.timezone, plan: data.plan, accounts: data.accounts });
    const total = totals(sel.rows).cost;
    const costs = new Map(byCost(groupBy(sel.rows, (r) => r.account)).map(([id, x]) => [id, x.cost]));
    const names = new Map(data.rows.map((r) => [r.account, r.accountName]));
    const accounts = [...names].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]): Choice => {
        const cost = costs.get(id) ?? 0;
        return {
            id, name, multiple: times(figures.accounts.find((a) => a.id === id)?.multiple), ...planLine(t, sel, id),
            cost: `${usd(cost)} · ${pct(total ? (cost / total) * 100 : 0)}`, folder: data.accounts.get(id)?.folder,
        };
    });
    const all: Choice = {
        name: t.allAccounts, plan: fill(t.accountsPaid, { accounts: count(t.accountCount, accounts.length), price: price(figures.paid.price) }),
        beta: accounts.some((a) => a.beta), multiple: times(figures.paid.multiple), cost: usd(total),
    };
    return [all, ...accounts];
}

// Two letters for each account on the rail, never the same for two of them (case aside): the initials of the first two
// words, else the first two letters; where those clash, the first two letters; where those still clash, the first
// letter and the account's place in the list
const letters = (name: string) => [...name.replace(/[^\p{L}\p{N}]/gu, '')];
const firstTwo = (name: string) => {
    const l = letters(name);
    return l.slice(0, 1).join('').toLocaleUpperCase() + l.slice(1, 2).join('').toLocaleLowerCase();
};
export function marks(names: string[]): string[] {
    const clash = (list: string[], i: number) => list.some((m, j) => j !== i && m.toLocaleLowerCase() === list[i]!.toLocaleLowerCase());
    const initials = names.map((n) => {
        const words = n.split(/\s+/).map(letters).filter((w) => w.length);
        return words.length > 1 ? (words[0]![0]! + words[1]![0]!).toLocaleUpperCase() : firstTwo(n);
    });
    const two = initials.map((m, i) => (clash(initials, i) ? firstTwo(names[i]!) : m));
    return two.map((m, i) => (clash(two, i) ? m.slice(0, 1) + (i + 1) : m));
}

// When a machine synced, in the page's time zone: today, yesterday or its date, with the time
function syncWhen(t: Texts, sel: Selection, iso: string) {
    const { d, h: hour, min } = localClock(sel.timezone)(iso);
    const time = `${pad(hour)}:${pad(min)}`;
    return d === sel.today ? fill(t.syncToday, { time }) : d === shiftDay(sel.today, -1) ? fill(t.syncYesterday, { time }) : `${d} ${time}`;
}

// When each machine last synced
export function syncLines(t: Texts, sel: Selection) {
    return sel.data.snaps.map((s) => {
        const at = Date.parse(s.updated);
        if (Number.isNaN(at)) return { machine: s.machine, when: t.syncUnknown, stale: true };
        return { machine: s.machine, when: syncWhen(t, sel, s.updated), stale: sel.now.getTime() - at > STALE };
    });
}

// The data card's rows: how many machines and the newest sync (amber when even that one is old; every machine's in the
// title), the prices in use (the page's address in the title), the days the records cover (none without a record)
export function dataRows(t: Texts, lang: Lang, sel: Selection) {
    const newest = Math.max(...sel.data.snaps.map((s) => Date.parse(s.updated)).filter((x) => !Number.isNaN(x)));
    const { table } = sel.data;
    const records = coverage(sel.data);
    return {
        sync: {
            parts: [count(t.scopeMachines, sel.data.snaps.length), Number.isFinite(newest) ? syncWhen(t, sel, new Date(newest).toISOString()) : t.syncUnknown],
            stale: !Number.isFinite(newest) || sel.now.getTime() - newest > STALE,
            title: syncLines(t, sel).map((m) => `${m.machine}: ${m.when}`).join('\n'),
        },
        // a fetched table as "pricing page", so the row stays one line; its address in the title
        prices: { parts: [/^https?:/.test(table.source) ? t.pricingPage : sourceName(LANGS[lang]!, table.source), shortDay(lang, table.date.slice(0, 10), sel.today)], title: table.source },
        records: records && shortRange(lang, records.first, records.last, sel.today),
    };
}

export interface SidebarProps {
    t: Texts;
    lang: Lang;
    route: Screen;
    collapsed: boolean;
    theme: ThemePref;
    sel: Selection; // the period and filters over every account
    account?: string;
    about?: About; // none in a page built without them
    overlay: boolean; // open over the page, on a narrow window
    phone: boolean; // folded, a strip: the logo and the button that opens it
    onCollapse(collapsed: boolean): void;
    onAccount(id?: string): void; // picked: this account (none: all of them), or all of them if it already was
    onTheme(theme: ThemePref): void;
    onLang(lang: Lang): void;
}

// One account: an "i" by the heading whose tooltip says the others show up too, and where their plans are set. Shown on
// hover, on focus and on a tap; hidden on blur, on Escape and on a press anywhere else (a tap elsewhere on a phone, which
// does not blur the button), and a moment after the pointer leaves the icon or the tooltip, so it can cross the gap onto
// the tooltip and stay (WCAG 1.4.13). Fixed under the icon, kept inside the window (the sidebar clips what sticks out of
// it).
const HINT_LINGER = 300; // ms the hint stays after the pointer leaves the icon or the hint
function AccountsHint({ t }: { t: Texts }) {
    const [at, setAt] = useState<{ left: number; top: number }>();
    const btn = useRef<HTMLButtonElement>(null);
    const box = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!at) return;
        const doc = box.current!.ownerDocument;
        const away = (e: Event) => !box.current!.contains(e.target as Node) && setAt(undefined);
        doc.addEventListener('pointerdown', away);
        return () => doc.removeEventListener('pointerdown', away);
    }, [!at]);
    const show = () => {
        const b = btn.current!.getBoundingClientRect();
        const room = btn.current!.ownerDocument.documentElement.clientWidth;
        setAt({ left: Math.max(8, Math.min(b.left, room - 268)), top: b.bottom + 6 });
    };
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const stay = () => clearTimeout(timer.current);
    const hide = () => {
        stay();
        setAt(undefined);
    };
    const leave = () => {
        stay();
        timer.current = setTimeout(hide, HINT_LINGER);
    };
    return h('span', { class: 'acct-info', ref: box },
        h('button', { type: 'button', class: 'info-btn', ref: btn, 'aria-label': t.aboutAccounts, 'aria-describedby': 'acct-hint',
            onMouseEnter: () => {
                stay();
                show();
            },
            onMouseLeave: leave, onFocus: show, onBlur: hide, onClick: show, onKeyDown: (e: KeyboardEvent) => e.key === 'Escape' && hide() },
        h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
            h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 11v6M12 7.5v.01' }))),
        h('span', { id: 'acct-hint', role: 'tooltip', class: 'tooltip', hidden: !at, style: at && { left: `${at.left}px`, top: `${at.top}px` }, onMouseEnter: stay, onMouseLeave: leave },
            withNode(t.oneAccount, 'cmd', h('code', null, 'cc-cost config'))));
}

function Language({ t, lang, open, onLang }: { t: Texts; lang: Lang; open: boolean; onLang(lang: Lang): void }) {
    const menu = useMenu();
    const label = fill(t.languageOf, { name: langName(lang) });
    return h('div', { class: 'lang', ref: menu.box },
        h('button', { type: 'button', class: open ? 'lang-btn' : 'icon-btn', 'aria-haspopup': 'menu', 'aria-expanded': String(menu.open), 'aria-label': label, title: label, onClick: menu.toggle },
            GLOBE(open ? 14 : 18), open && langName(lang)),
        menu.open && h('div', { role: 'menu', 'aria-label': t.language, class: 'lang-menu' },
            LANG_LIST.map((l) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(l === lang), tabindex: -1, ...menu.item, onClick: () => {
                menu.close();
                onLang(l);
            } }, h('span', null, langName(l)), h('span', { class: 'code' }, l.toUpperCase())))));
}

export function Sidebar(p: SidebarProps) {
    const { t, lang } = p;
    // The overlay as drawn: closed back to the rail or the strip, it stays over the page while it narrows or slides out
    // (style.css), until that animation ends or 260 ms have passed, and the strip then fades in (reveal); opened, or the
    // window wide again, it follows at once
    const [shown, setShown] = useState(p.overlay);
    const [reveal, setReveal] = useState(false);
    if (p.overlay !== shown && (p.overlay || !p.collapsed)) {
        setShown(p.overlay);
        setReveal(false);
    }
    const closing = shown && !p.overlay;
    const closed = () => {
        setShown(false);
        setReveal(true);
    };
    useEffect(() => {
        if (!closing) return;
        const later = setTimeout(closed, 260);
        return () => clearTimeout(later);
    }, [closing]);
    // closing on a narrow window it takes the rail's layout at once, the width narrowing around it (style.css); on a
    // phone it slides out whole
    const collapsed = p.collapsed && !(closing && p.phone);
    const open = !collapsed;
    const side = collapsed ? t.expand : t.collapse;
    const { about } = p;
    const brand = [logo(28), open && h('span', { class: 'brand' }, 'cc-cost', about && h('span', { class: 'version' }, 'v' + about.version))];
    const choices = accountChoices(t, p.sel);
    const mark = marks(choices.map((c) => c.name));
    const modes: Record<ThemePref, string> = { light: t.themeLight, dark: t.themeDark, system: t.themeSystem };
    const next = THEMES[(THEMES.indexOf(p.theme) + 1) % 3]!; // the rail's button: system, light, dark, system…
    const data = open && dataRows(t, lang, p.sel);
    return h('aside', { class: `side${collapsed ? ' collapsed' : ''}${p.overlay || closing ? ' overlay' : ''}${closing ? ' closing' : ''}${reveal && collapsed ? ' reveal' : ''}`,
        onAnimationEnd: (e: AnimationEvent) => closing && e.target === e.currentTarget && closed() },
        h('div', { class: 'side-head' },
            h('a', { class: 'brand-link', href: '#overview', 'aria-label': `cc-cost, ${t.screens.overview}`, title: t.screens.overview }, brand),
            h('button', { type: 'button', class: 'icon-btn', 'aria-label': side, title: side, 'aria-expanded': String(open), onClick: () => p.onCollapse(open) },
                svg(18, 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M9 4v16', open ? 'M16 10l-2 2 2 2' : 'M14 10l2 2-2 2'))),
        // the screens and the accounts scroll when the window is too short for them; the foot stays in view
        !(p.phone && collapsed) && [
            h('div', { class: 'side-scroll' },
            h('nav', { 'aria-label': t.sections, class: 'side-nav' },
                SCREENS.map((s) => h('a', { href: `#${s}`, 'aria-current': p.route === s ? 'page' : undefined, 'aria-label': t.screens[s], title: t.screens[s] },
                    svg(18, ICONS[s]), open && h('span', null, t.screens[s])))),
            h('div', { class: 'side-accounts' },
                open && h('h2', null, t.accounts, choices.length === 2 && h(AccountsHint, { t })),
                choices.map((c, i) => {
                    const label = `${c.name}, ${c.plan}, ${c.multiple}, ${c.cost}`;
                    const on = p.account === c.id;
                    return h('button', { type: 'button', class: 'acct', 'aria-pressed': String(on), 'aria-label': label, title: label,
                        onClick: () => p.onAccount(c.id) },
                    open ? [
                        h('span', { class: 'acct-row' }, h('span', { class: 'acct-name', title: c.folder }, c.name), h('span', { class: 'acct-mult' }, c.multiple)),
                        h('span', { class: 'acct-plan' }, c.plan, c.beta && h('span', { class: 'beta', title: t.betaTitle }, t.beta)),
                        h('span', { class: 'acct-cost' }, c.cost),
                    ] : h('span', { class: 'acct-initial' }, mark[i]));
                }))),
            h('div', { class: 'side-foot' },
                data && h('section', { class: 'data-card', 'aria-label': t.data },
                    h('h2', null, t.data),
                    h('dl', null,
                        h('dt', null, t.syncRow),
                        h('dd', { class: data.sync.stale ? 'stale' : undefined, title: data.sync.title },
                            h('span', { class: 'dot', 'aria-hidden': 'true' }), joined(data.sync.parts)),
                        h('dt', null, t.pricesRow), h('dd', { title: data.prices.title }, joined(data.prices.parts)),
                        data.records && [h('dt', null, t.recordsRow), h('dd', null, data.records)])),
                h('div', { class: 'view-row' },
                    open
                        ? h(Radios<ThemePref>, { label: t.theme, cls: 'themes', value: p.theme, onPick: p.onTheme,
                            items: THEMES.map((k) => ({ key: k, content: THEME_ICONS[k](), label: modes[k] })) })
                        : h('button', { type: 'button', class: 'icon-btn', 'aria-label': fill(t.themeButton, { mode: modes[p.theme] }), title: fill(t.themeButton, { mode: modes[p.theme] }),
                            onClick: () => p.onTheme(next) }, THEME_ICONS[p.theme]()),
                    h(Language, { t, lang, open, onLang: p.onLang })),
                open && about && [
                    h('div', { class: 'rule', 'aria-hidden': 'true' }),
                    h('div', { class: 'links-row' },
                        h('span', null, t.links),
                        h('span', { class: 'links' },
                            [[about.repo, t.github, GITHUB], [about.npm, t.npm, NPM], [about.home, t.website, WEBSITE]].map(([href, label, icon]) =>
                                h('a', { ...away(href as string), class: 'icon-link', 'aria-label': label, title: label }, icon)))),
                ]),
        ]);
}
