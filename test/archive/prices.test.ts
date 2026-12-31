import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { OLD_PRICING, OVERRIDES, decode, encode, pricesPath } from '../../src/archive/files.ts';
import { fetchPage, loadPrices, type PricesOptions } from '../../src/archive/prices.ts';
import { BUNDLED, PRICING_URL, parsePricingPage, storedTable, withFallback, type PriceTable } from '../../src/core/pricing.ts';

const fixture = fs.readFileSync(new URL('../fixtures/pricing-2026-12-19.md', import.meta.url), 'utf8');
const NOW = new Date('2026-12-19T12:00:00Z');
const FRESH = '2026-12-19T01:00:00Z'; // 11 h before NOW
const STALE = '2026-12-18T11:00:00Z'; // 25 h before NOW

// a stored table whose one model's price tells it apart
const table = (date: string, p: number): PriceTable => ({
    date, source: PRICING_URL, models: { 'claude-opus-5': [p, p, p, p, p] }, fast: {}, webSearch: 0.01, tiers: {},
});
const prices = (machine: string, t: unknown): [string, string] => [pricesPath(machine), encode(pricesPath(machine), t)];
const opus = (t: PriceTable) => t.models['claude-opus-5']![0];

// a fetch that records its calls and answers with text, or throws
function spy(answer: string | Error = fixture) {
    const calls: string[] = [];
    const fn = async (url: string) => {
        calls.push(url);
        if (answer instanceof Error) throw answer;
        return answer;
    };
    return { calls, fn };
}
const load = (files: Map<string, string>, more: Partial<PricesOptions> = {}) =>
    loadPrices(files, { machine: 'pc', now: NOW, fetch: spy(new Error('no fetch expected')).fn, ...more });

// a model table of five models, then whatever follows it
const page = (rest: string) => `
## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 4.8 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Sonnet 4.6 | $3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok | $15 / MTok |
| Claude Sonnet 5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.20 / MTok | $10 / MTok |
| Claude Haiku 4.5 | $1 / MTok | $1.25 / MTok | $2 / MTok | $0.10 / MTok | $5 / MTok |
| Claude Fable 5.1 | $10 / MTok | $12.50 / MTok | $20 / MTok | $0.25 / MTok | $50 / MTok |

${rest}`;

test('fetchPage: the body of a 200, an error naming the status otherwise', async (t) => {
    const server = http.createServer((req, res) => {
        res.statusCode = req.url === '/ok' ? 200 : 500;
        res.end(req.url === '/ok' ? 'page text' : 'oops');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal(await fetchPage(`${base}/ok`), 'page text');
    await assert.rejects(fetchPage(`${base}/fail`), { message: 'HTTP 500' });
});

test('loadPrices: the newest table among the machines is the stored one', async () => {
    const files = new Map([prices('a', table('2026-12-19T02:00:00Z', 1)), prices('b', table(FRESH, 2)), prices('c', table('2026-12-19T03:00:00Z', 3))]);
    const r = await load(files);
    assert.equal(opus(r.table), 3);
    assert.deepEqual(r.table, storedTable(table('2026-12-19T03:00:00Z', 3)));
    assert.equal(r.note, undefined);
    assert.equal(r.write, undefined);
});

test('loadPrices: a date that does not parse is older than any that does', async () => {
    for (const order of [['x', 'y'], ['y', 'x']]) {
        const dated = { x: table('not a date', 1), y: table(FRESH, 2) };
        const files = new Map(order.map((m) => prices(m, dated[m as 'x' | 'y'])));
        assert.equal(opus((await load(files)).table), 2);
    }
});

test('loadPrices: a fresh table is not fetched again, a table dated in the future counts as fresh', async () => {
    for (const date of [FRESH, '2026-12-20T00:00:00Z']) {
        const fetch = spy();
        const r = await load(new Map([prices('b', table(date, 2))]), { fetch: fetch.fn });
        assert.deepEqual(fetch.calls, []);
        assert.equal(opus(r.table), 2);
    }
});

test('loadPrices: a table dated over a day ahead is ignored; within a day ahead it is fresh', async () => {
    const ahead = (h: number) => new Date(NOW.getTime() + h * 3600 * 1000).toISOString();
    const fetch = spy(new Error('HTTP 503'));
    const r = await load(new Map([prices('wrong', table(ahead(48), 1)), prices('b', table(ahead(-48), 2))]), { fetch: fetch.fn });
    assert.deepEqual(fetch.calls, [PRICING_URL]);
    assert.deepEqual(r.table, storedTable(table(ahead(-48), 2)));
    assert.equal(r.note, 'fetch');
    // alone, it is no table at all
    assert.deepEqual((await load(new Map([prices('wrong', table(ahead(48), 1))]), { offline: true })).table, storedTable(undefined));
    for (const h of [1, 24]) {
        const soon = spy();
        assert.equal(opus((await load(new Map([prices('b', table(ahead(h), 2))]), { fetch: soon.fn })).table), 2);
        assert.deepEqual(soon.calls, []);
    }
});

test('loadPrices: a stale table is fetched, parsed and written to the own machine\'s file', async () => {
    const fetch = spy();
    const r = await load(new Map([prices('b', table(STALE, 2))]), { fetch: fetch.fn });
    assert.deepEqual(fetch.calls, [PRICING_URL]);
    const live = parsePricingPage(fixture, NOW.toISOString());
    assert.ok(live.ok);
    assert.deepEqual(r.table, withFallback(live.table));
    assert.equal(r.note, undefined);
    assert.deepEqual([...r.write!.keys()], [pricesPath('pc')]);
    const written = decode(pricesPath('pc'), r.write!.get(pricesPath('pc'))!) as PriceTable;
    assert.deepEqual(written, live.table);
    assert.equal('overrides' in written, false);
});

test('loadPrices: refresh fetches a fresh table, from the given url', async () => {
    const fetch = spy();
    const r = await load(new Map([prices('b', table(FRESH, 2))]), { fetch: fetch.fn, refresh: true, url: 'http://x/p.md' });
    assert.deepEqual(fetch.calls, ['http://x/p.md']);
    assert.ok(r.write);
});

test('loadPrices: offline and refresh with a fresh table: the stored one, no note', async () => {
    const r = await load(new Map([prices('b', table(FRESH, 2))]), { offline: true, refresh: true });
    assert.equal(opus(r.table), 2);
    assert.equal(r.note, undefined);
});

test('loadPrices: a failed fetch notes it with its message, and uses the stored table', async () => {
    const r = await load(new Map([prices('b', table(STALE, 2))]), { fetch: spy(new Error('HTTP 503')).fn });
    assert.equal(r.note, 'fetch');
    assert.equal(r.detail, 'HTTP 503');
    assert.deepEqual(r.table, storedTable(table(STALE, 2)));
    assert.equal(r.write, undefined);
});

test('loadPrices: a page that does not parse notes the reason; without a stored table, bundled prices', async () => {
    const fast = page('### Fast mode pricing\n\n| Model | Input | Output |\n| ----- | ----- | ----- |\n');
    for (const [text, note] of [[fast, 'fast'], ['## Model pricing\n\nnothing here\n', 'models']] as const) {
        const r = await load(new Map(), { fetch: spy(text).fn });
        assert.equal(r.note, note);
        assert.deepEqual(r.table, storedTable(undefined));
        assert.equal(r.write, undefined);
    }
});

test('loadPrices: offline with only pricing.json: its table, noted offline', async () => {
    const old = { ...table(STALE, 4), overrides: { 'claude-opus-5': [9, 9, 9, 9, 9] } };
    const r = await load(new Map([[OLD_PRICING, JSON.stringify(old)]]), { offline: true });
    assert.equal(r.note, 'offline');
    assert.equal(opus(r.table), 4);
    assert.deepEqual(r.table.overrides, old.overrides);
});

test('loadPrices: pricing.json is a candidate like any machine\'s table', async () => {
    const files = new Map([prices('b', table(STALE, 2)), [OLD_PRICING, JSON.stringify(table(FRESH, 4))]]);
    assert.equal(opus((await load(files)).table), 4);
    // without models it is no candidate (written by hand: only overrides)
    const only = new Map([prices('b', table(FRESH, 2)), [OLD_PRICING, JSON.stringify({ date: '2026-12-19T11:00:00Z' })]]);
    assert.equal(opus((await load(only)).table), 2);
});

test('loadPrices: pricing.json without a date that is a string is no candidate', async () => {
    for (const date of [5, null, undefined]) {
        const r = await load(new Map([[OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), date })]]), { offline: true });
        assert.deepEqual(r.table, storedTable(undefined), String(date));
        assert.equal(r.note, 'offline');
    }
});

test('loadPrices: nothing at all, offline: bundled prices', async () => {
    const r = await load(new Map(), { offline: true });
    assert.deepEqual(r.table, storedTable(undefined));
    assert.deepEqual(r.table.models, BUNDLED.models);
    assert.equal(r.note, 'offline');
});

test('loadPrices: damaged or malformed prices files are skipped', async () => {
    const files = new Map([
        prices('good', table(STALE, 2)),
        [pricesPath('damaged'), 'not a container'],
        [pricesPath('moved'), encode(pricesPath('other'), table(FRESH, 3))],
        prices('noModels', { date: FRESH }),
        prices('modelsArray', { ...table(FRESH, 3), models: [] }),
        prices('noDate', { ...table(FRESH, 3), date: 5 }),
        prices('null', null),
        [OLD_PRICING, 'not json'],
        ['machines/pc/2026-12.cc-cost', encode('machines/pc/2026-12.cc-cost', table(FRESH, 3))],
    ]);
    const r = await load(files, { offline: true });
    assert.equal(opus(r.table), 2);
    assert.equal(r.note, 'offline');
});

test('loadPrices: overrides of pricing.cc-cost win over pricing.json\'s, on a stored and on a live table', async () => {
    const own = { 'claude-opus-5': [1, 1, 1, 1, 1] }, old = { 'claude-opus-5': [9, 9, 9, 9, 9] };
    const files = new Map([[OVERRIDES, encode(OVERRIDES, { overrides: own })], [OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides: old })]]);
    const stored = await load(files);
    assert.deepEqual(stored.table.overrides, own);
    assert.equal(stored.badOverrides, undefined);
    const live = await load(files, { refresh: true, fetch: spy().fn });
    assert.deepEqual(live.table.overrides, own);
    assert.equal('overrides' in (decode(pricesPath('pc'), live.write!.get(pricesPath('pc'))!) as PriceTable), false);
});

test('loadPrices: pricing.cc-cost without overrides has none, even when pricing.json has', async () => {
    const files = new Map([[OVERRIDES, encode(OVERRIDES, {})], [OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides: { x: [1] } })]]);
    const r = await load(files);
    assert.equal('overrides' in r.table, false);
    assert.equal(r.badOverrides, undefined);
});

test('loadPrices: overrides only in pricing.json (written by hand, no table) are used over bundled prices', async () => {
    const files = new Map([[OLD_PRICING, JSON.stringify({ overrides: { x: [1, 2, 3, 4, 5] } })]]);
    const r = await load(files, { offline: true });
    assert.deepEqual(r.table.overrides, { x: [1, 2, 3, 4, 5] });
    assert.deepEqual(r.table.models, BUNDLED.models);
});

test('loadPrices: overrides that are not a plain object are ignored and noted', async () => {
    const cases: Map<string, string>[] = [
        ...[[1, 2], 'x', null].map((overrides) => new Map([[OVERRIDES, encode(OVERRIDES, { overrides })]])),
        new Map([[OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides: 'x' })]]),
        new Map([[OVERRIDES, 'damaged'], [OLD_PRICING, JSON.stringify({ overrides: { x: [1] } })]]),
    ];
    for (const files of cases) {
        const r = await load(files, { offline: true });
        assert.equal(r.badOverrides, true, [...files.values()].join());
        assert.equal('overrides' in r.table, false);
    }
});

// 2.0's pricing.json, the newest table: the page reads no pricing.json, so a sync copies it for the page
const carried = (r: Awaited<ReturnType<typeof load>>) =>
    [...(r.carry ?? [])].map(([file, text]) => [file, decode(file, text)]);
const OWN = { 'claude-opus-5': [9, 9, 9, 9, 9] };

test('loadPrices: pricing.json the newest: its table carried as this machine\'s prices file, as it is but its overrides, which go to pricing.cc-cost', async () => {
    // fresh, and offline and stale: its own date and source, so a newer page is still fetched when online
    for (const [date, more] of [[FRESH, {}], [STALE, { offline: true }]] as const) {
        const r = await load(new Map([[OLD_PRICING, JSON.stringify({ ...table(date, 4), overrides: OWN })]]), more);
        assert.deepEqual(carried(r), [[pricesPath('pc'), table(date, 4)], [OVERRIDES, { overrides: OWN }]]);
        assert.equal(r.write, undefined);
    }
    // a failed fetch: the same
    const failed = await load(new Map([[OLD_PRICING, JSON.stringify(table(STALE, 4))]]), { fetch: spy(new Error('down')).fn });
    assert.deepEqual(carried(failed), [[pricesPath('pc'), table(STALE, 4)]]);
    // whether or not this machine has a prices file: an older one is replaced
    const older = await load(new Map([prices('pc', table(STALE, 2)), [OLD_PRICING, JSON.stringify(table(FRESH, 4))]]));
    assert.deepEqual(carried(older), [[pricesPath('pc'), table(FRESH, 4)]]);
});

test('loadPrices: pricing.json\'s overrides go to pricing.cc-cost only while it is absent, and only as a plain object with prices', async () => {
    const own = [OVERRIDES, encode(OVERRIDES, { overrides: { x: [1, 1, 1, 1, 1] } })] as [string, string];
    const there = await load(new Map([own, [OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides: OWN })]]));
    assert.deepEqual(carried(there).map(([file]) => file), [pricesPath('pc')]);
    for (const overrides of [{}, 'x', [1]]) {
        const r = await load(new Map([[OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides })]]));
        assert.deepEqual(carried(r).map(([file]) => file), [pricesPath('pc')], JSON.stringify(overrides));
    }
});

test('loadPrices: a page fetched in place of pricing.json\'s table is written, and only the overrides are carried', async () => {
    const r = await load(new Map([[OLD_PRICING, JSON.stringify({ ...table(STALE, 4), overrides: OWN })]]), { fetch: spy().fn });
    assert.ok(r.write!.has(pricesPath('pc')));
    assert.deepEqual(carried(r), [[OVERRIDES, { overrides: OWN }]]);
    assert.equal((await load(new Map([[OLD_PRICING, JSON.stringify(table(STALE, 4))]]), { fetch: spy().fn })).carry, undefined);
});

test('loadPrices: pricing.json as new as the newest machine\'s table still carries; a file already holding it is not written again', async () => {
    const old = [OLD_PRICING, JSON.stringify({ ...table(FRESH, 4), overrides: OWN })] as [string, string];
    // another machine's table of the same date
    assert.deepEqual(carried(await load(new Map([prices('b', table(FRESH, 2)), old]))), [[pricesPath('pc'), table(FRESH, 4)], [OVERRIDES, { overrides: OWN }]]);
    // after a carry: this machine's file holds the table; a deleted pricing.cc-cost comes back, nothing else is written
    assert.deepEqual(carried(await load(new Map([prices('pc', table(FRESH, 4)), old]))), [[OVERRIDES, { overrides: OWN }]]);
    const own = [OVERRIDES, encode(OVERRIDES, { overrides: OWN })] as [string, string];
    assert.equal((await load(new Map([prices('pc', table(FRESH, 4)), old, own]))).carry, undefined);
});

test('loadPrices: pricing.json\'s table is not carried when a machine\'s is newer; its overrides are, while pricing.cc-cost is missing, as the CLI applies them then', async () => {
    for (const files of [
        new Map([prices('pc', table(FRESH, 2)), [OLD_PRICING, JSON.stringify({ ...table(STALE, 4), overrides: OWN })]]),
        new Map([[OLD_PRICING, JSON.stringify({ overrides: OWN })]]),
    ]) {
        const r = await load(files, { offline: true });
        assert.deepEqual(carried(r), [[OVERRIDES, { overrides: OWN }]], [...files.keys()].join());
        assert.deepEqual(r.table.overrides, OWN);
    }
    for (const files of [new Map<string, string>(), new Map([[OLD_PRICING, 'null']]), new Map([[OLD_PRICING, '5']])])
        assert.equal((await load(files, { offline: true })).carry, undefined, [...files.values()].join());
});
