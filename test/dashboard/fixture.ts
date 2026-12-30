// The archive the models, projects and sessions screens are tested on, and the happy-dom helpers their tests share.
// Two machines and three accounts; a fast mode, a model priced at a higher tier, a project without session ids, session
// notes for some sessions and not others.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { h, render, type ComponentChildren } from 'preact';
import { storedTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN, type Row, type Snapshot } from '../../src/core/types.ts';
import { select, viewData, type Filters, type Period } from '../../src/core/view.ts';
import { App, type AppProps } from '../../src/dashboard/app.ts';
import type { Loaded } from '../../src/dashboard/load.ts';

export const TABLE = storedTable(undefined);
export const IST = 'Europe/Istanbul'; // UTC+3 all year
export const NOW = new Date('2026-12-20T10:30:00Z'); // 13:30 in Istanbul, a Sunday

const counters = (calls: number, over: Partial<Record<keyof typeof T, number>> = {}) => {
    const t = new Array(T_LEN).fill(0);
    t[T.calls] = calls;
    for (const [k, v] of Object.entries(over)) t[T[k as keyof typeof T]] = v;
    return t;
};
export const tokens = (calls: number, ctx: number, out = 1000) =>
    counters(calls, { input: 100 * calls, write5m: 2000 * calls, read: (ctx - 2100) * calls, output: out * calls, maxContext: ctx, webSearch: calls });
export const row = (d: string, p: string, s: string, m: string, ac: string | undefined, t: number[], over: Partial<Row> = {}): Row =>
    ({ d, p, s, m, ...(ac && { ac }), t, ...over });

export const mac: Snapshot = {
    schema: 4, machine: 'mac', updated: '2026-12-20T09:00:00Z', timezone: IST,
    accounts: { 'acc-p': { name: 'Personal', plan: 'max5x' }, 'acc-w': { name: 'Work', plan: 'teamPremium' } },
    rows: [
        row('2026-11-28', 'api', 's1aaaaaaaa', 'claude-opus-5-5', 'acc-w', tokens(10, 150_000)),
        row('2026-11-28', UNKNOWN, UNKNOWN, 'claude-opus-4-8', undefined, counters(3, { input: 1000, output: 1000 })),
        row('2026-12-01', 'api', 's2bbbbbbbb', 'claude-opus-5-5', 'acc-w', tokens(40, 320_000)),
        row('2026-12-01', 'web', 's3cccccccc', 'claude-haiku-5-5', 'acc-p', tokens(20, 140_000), { hi: { '100000': [0, 0, 0, 2_000_000, 10_000] } }),
        row('2026-12-14', 'web', 's3cccccccc', 'claude-haiku-5-5', 'acc-p', tokens(5, 30_000)),
        row('2026-12-19', 'api', 's4dddddddd', 'claude-opus-5-5', 'acc-w', tokens(12, 600_000), { f: 1 }),
        row('2026-12-20', 'api', 's5eeeeeeee', 'claude-sonnet-5-5', 'acc-p', tokens(8, 90_000)),
    ],
    hourly: [],
    sessions: {
        s2bbbbbbbb: { p: 'api', first: '2026-12-01T07:12:00Z', last: '2026-12-01T12:52:00Z' }, // 10:12 to 15:52 in Istanbul
        s5eeeeeeee: { p: 'api', first: '2026-12-20T08:00:00Z', last: '2026-12-20T08:35:00Z' },
    },
    limits: [],
};
export const pc: Snapshot = {
    schema: 4, machine: 'pc', updated: '2026-12-16T09:00:00Z', timezone: 'UTC',
    accounts: { 'acc-w': { name: 'Work', plan: 'teamPremium' } },
    rows: [
        row('2026-12-10', 'infra', 's6ffffffff', 'claude-opus-5-5', 'acc-w', tokens(30, 250_000)),
        row('2026-12-19', 'api', 's7gggggggg', 'claude-fable-5-2', 'acc-w', tokens(6, 210_000)),
    ],
    hourly: [],
    sessions: {},
    limits: [],
};
export const DATA = viewData([mac, pc], TABLE);
export const EMPTY = viewData([], TABLE);
export const sel = (period: Period = '30d', filters: Filters = {}, data = DATA, now = NOW) => select(data, period, filters, now, IST);
export const FILTERS: Filters[] = [{}, { machine: ['pc'] }, { project: ['api'] }, { model: ['claude-haiku-5-5'] }, { account: 'acc-w' }];

// A fresh happy-dom window per test: call in beforeEach, close in afterEach
export function dom() {
    let win: Window;
    const body = () => win.document.body as unknown as Element;
    const $ = (q: string) => win.document.querySelector(q) as unknown as HTMLElement | null;
    const $$ = (q: string) => [...win.document.querySelectorAll(q)] as unknown as HTMLElement[];
    return {
        open: () => {
            win = new Window();
        },
        close: async () => {
            render(null, body());
            await win.happyDOM.close();
        },
        win: () => win,
        show: (node: ComponentChildren) => render(node, body()),
        $, $$,
        text: (q: string) => $(q)!.textContent,
        texts: (q: string) => $$(q).map((e) => e.textContent),
        // An element's absence as a boolean: a failed assert.equal(element, null) inspects the element's whole happy-dom
        // graph to print the diff, and once grew to hundreds of GB
        none: (q: string) => assert.ok(!$(q), `${q} is shown`),
        cells: (q: string) => $$(q).map((tr) => [...tr.children].map((c) => c.textContent)),
        focused: (el: HTMLElement | undefined) => win.document.activeElement === (el as unknown),
        key: async (el: Element, key: string) => {
            const e = new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            el.dispatchEvent(e as unknown as Event);
            await tick();
            return e.defaultPrevented;
        },
        fire: async (el: Element, type: string) => {
            el.dispatchEvent(new win.Event(type, { bubbles: type !== 'mouseenter' && type !== 'focus' }) as unknown as Event);
            await tick();
        },
        // the whole page on a route
        page: (over: Partial<AppProps> = {}) => {
            const props: AppProps = {
                loaded: LOADED, http: false, folder: '/Users/me/cc-cost/', now: NOW, timezone: IST, route: 'overview', lang: 'en', themePref: 'light', systemDark: false, collapsed: false, narrow: false, phone: false, width: 640, room: 1280,
                save: () => {}, saveView: () => {}, retry: () => {}, motion: (_, update) => void update(), ...over,
            };
            render(null, body());
            render(h(App, props), body());
        },
    };
}
export const LOADED: Loaded = { snaps: [mac, pc], prices: TABLE, old: [], problems: [] };
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const close = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what ?? ''} ${a} != ${b}`);

// The same archive with hourly data and limit events, for the limits and machines screens. Today (December 20 in
// Istanbul, 13:30): Work's window from 22:00 yesterday runs into today, its next one opens at 09:00 and is still open,
// with a rate-limit hit at 10:40; Personal's windows open at 00:00 and at 12:00. A third account on pc is a sponsored seat.
export const hour = (d: string, h: number, m: string, ac: string | undefined, calls: number) => ({ d, h, m, ...(ac && { ac }), t: tokens(calls, 50_000) });
export const macH: Snapshot = {
    ...mac,
    hourly: [
        hour('2026-12-19', 22, 'claude-opus-5-5', 'acc-w', 4),
        hour('2026-12-20', 0, 'claude-sonnet-5-5', 'acc-p', 2),
        hour('2026-12-20', 1, 'claude-sonnet-5-5', 'acc-p', 1),
        hour('2026-12-20', 9, 'claude-opus-5-5', 'acc-w', 6),
        hour('2026-12-20', 10, 'claude-opus-5-5', 'acc-w', 3),
        hour('2026-12-20', 12, 'claude-sonnet-5-5', 'acc-p', 5),
        hour('2026-12-14', 10, 'claude-haiku-5-5', 'acc-p', 8), // a Monday
    ],
    limits: [
        { ts: '2026-12-20T07:40:00Z', type: 'five_hour', status: 'rejected', ac: 'acc-w' },
        { ts: '2026-12-20T07:10:00Z', type: 'five_hour', status: 'allowed_warning', ac: 'acc-w' },
    ],
};
export const pcH: Snapshot = {
    ...pc,
    accounts: { ...pc.accounts, 'acc-s': { name: 'Sponsored', plan: 'free' } },
    rows: [...pc.rows, row('2026-12-12', 'infra', 's8hhhhhhhh', 'claude-sonnet-5-5', 'acc-s', tokens(4, 80_000))],
    hourly: [hour('2026-12-12', 15, 'claude-sonnet-5-5', 'acc-s', 4)],
    limits: [{ ts: '2026-12-01T12:05:00Z', type: 'seven_day', status: 'rejected', ac: 'acc-w' }, { ts: '2026-12-02T08:00:00Z', type: 'opus_weekly', status: 'rejected', ac: 'acc-s' }],
};
export const DATA_H = viewData([macH, pcH], TABLE);
export const LOADED_H: Loaded = { snaps: [macH, pcH], prices: TABLE, old: [], problems: [] };
