import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scan } from '../../src/scan/scan.ts';
import { PROJECT, call, claudeDir, route } from './transcripts.ts';
import { anonymous } from '../../src/scan/project.ts';
import { T } from '../../src/core/types.ts';
import { addMinute, minutesOf, priceRows } from '../../src/core/aggregate.ts';
import { BUNDLED, tierThresholds } from '../../src/core/pricing.ts';

const opts = { timezone: 'Europe/Istanbul', anonymize: false, thresholds: {} };

test('streaming duplicates keep the line with the most output', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { output_tokens: 5 }), call('1', {}, { output_tokens: 300 }), call('1', {}, { output_tokens: 300 })] });
    const r = await scan([dir], opts);
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0]!.t[T.output], 300);
    assert.equal(r.rows[0]!.t[T.calls], 1);
    assert.equal(r.duplicates, 2);
    assert.equal(r.files, 1);
    assert.deepEqual(r.owners, {});
});

test('a copy without an output count loses to one with it', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { output_tokens: undefined }), call('1', {}, { output_tokens: 7 }), call('1', {}, { output_tokens: undefined })] });
    const r = await scan([dir], opts);
    assert.equal(r.rows[0]!.t[T.output], 7);
    assert.equal(r.duplicates, 2);
});

test('a message copied into another file by resume counts once', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')], 'b.jsonl': [call('1'), call('2')] });
    const r = await scan([dir], opts);
    assert.equal(r.rows[0]!.t[T.calls], 2);
});

test('token counters and cache tiers', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { output_tokens_details: { thinking_tokens: 40 }, server_tool_use: { web_search_requests: 2 } })] });
    const t = (await scan([dir], opts)).rows[0]!.t;
    assert.deepEqual(
        [t[T.input], t[T.write5m], t[T.write1h], t[T.read], t[T.output], t[T.thinking], t[T.webSearch], t[T.maxContext]],
        [10, 0, 50, 1000, 100, 40, 2, 1060],
    );
});

test('web fetches and context buckets', async () => {
    const dir = claudeDir({
        'a.jsonl': [
            call('1', {}, { server_tool_use: { web_fetch_requests: 3 } }),
            call('2', {}, { cache_read_input_tokens: 600_000 }),
            // a line with only output: every other counter is absent
            call('3', {}, { input_tokens: undefined, cache_read_input_tokens: undefined, cache_creation_input_tokens: undefined, cache_creation: undefined, output_tokens: undefined }),
        ],
    });
    const t = (await scan([dir], opts)).rows[0]!.t;
    assert.equal(t[T.webFetch], 3);
    assert.deepEqual([t[T.ctx50k], t[T.ctx200k], t[T.ctx500k], t[T.ctxOver500k]], [2, 0, 0, 1]);
    assert.equal(t[T.calls], 3);
});

test('legacy combined cache counter counts as the 5m tier', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { cache_creation: undefined, cache_creation_input_tokens: 70 })] });
    const t = (await scan([dir], opts)).rows[0]!.t;
    assert.equal(t[T.write5m], 70);
    assert.equal(t[T.write1h], 0);
});

test('a 1h-only cache split leaves the combined counter out of the 5m tier', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { cache_creation: { ephemeral_1h_input_tokens: 50 } })] });
    const t = (await scan([dir], opts)).rows[0]!.t;
    assert.deepEqual([t[T.write5m], t[T.write1h]], [0, 50]);
});

test('days split at local midnight, not UTC', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', { timestamp: '2026-08-28T22:30:00.000Z' })] });
    assert.equal((await scan([dir], opts)).rows[0]!.d, '2026-08-29');
    assert.equal((await scan([dir], { ...opts, timezone: 'UTC' })).rows[0]!.d, '2026-08-28');
});

test('a session across local midnight and a month boundary', async () => {
    // Istanbul is UTC+3: 23:30 on Aug 31, then 00:30 on Sep 1
    const dir = claudeDir({
        'a.jsonl': [call('2', { timestamp: '2026-08-31T21:30:00.000Z' }), call('1', { timestamp: '2026-08-31T20:30:00.000Z' })],
    });
    const r = await scan([dir], opts);
    assert.deepEqual(r.rows.map((row) => row.d).sort(), ['2026-08-31', '2026-09-01']);
    assert.deepEqual(r.hourly.map((h) => [h.d, h.h]).sort(), [['2026-08-31', 23], ['2026-09-01', 0]]);
    assert.deepEqual(r.sessions, { 'sess-1': { p: 'app', first: '2026-08-31T20:30:00.000Z', last: '2026-08-31T21:30:00.000Z' } });
});

test('dimensions: project, fast mode, subagent, attribution', async () => {
    const dir = claudeDir({
        'a.jsonl': [
            call('1', {}, { speed: 'fast' }),
            call('2', { isSidechain: true, attributionAgent: 'Explore', attributionSkill: 'code-review', effort: 'xhigh' }),
            call('3', { isSidechain: true, attributionMcpServer: 'github', entrypoint: 'sdk-cli', sessionKind: 'bg' }),
        ],
    });
    const rows = (await scan([dir], opts)).rows;
    const fast = rows.find((r) => r.f === 1)!;
    const sub = rows.find((r) => r.a === 'Explore')!;
    const bg = rows.find((r) => r.bg === 1)!;
    assert.equal(fast.p, 'app');
    assert.equal(sub.k, 'code-review');
    assert.equal(sub.e, 'xhigh');
    assert.deepEqual([bg.a, bg.x, bg.ep], ['subagent', 'github', 'sdk-cli']);
    assert.ok(!('a' in fast), 'absent dimensions are not written');
});

test('a call without session or cwd', async () => {
    const dir = claudeDir({ 'a.jsonl': [{ ...route('login'), sessionId: undefined }, call('1', { sessionId: undefined, cwd: undefined })] });
    const r = await scan([dir], opts);
    assert.deepEqual([r.rows[0]!.s, r.rows[0]!.p, r.rows[0]!.cr], ['', '(unknown)', 'anthropic/login']);
});

test('synthetic messages and non-assistant lines are ignored', async () => {
    const dir = claudeDir({
        'a.jsonl': [
            call('1', {}, {}),
            { ...call('2'), message: { ...call('2').message, model: '<synthetic>' } },
            { ...call('3'), message: { ...call('3').message, model: undefined } },
            { ...call('4'), timestamp: undefined },
            { type: 'user', message: { usage: {} } },
            { type: 'assistant', message: { content: 'usage' } },
            { type: 'session-owner', accountUuid: 'u', organizationUuid: 'o', via: 'login', sessionId: 'sess-1' },
        ],
    });
    assert.equal((await scan([dir], opts)).rows[0]!.t[T.calls], 1);
});

test('the scan goes on past a line that is not JSON and a cut-off last line', async () => {
    const dir = claudeDir({ 'a.jsonl': ['not json "usage"', call('1'), JSON.stringify(call('2')).slice(0, 80)] });
    const r = await scan([dir], opts);
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0]!.t[T.calls], 1);
});

test('an unknown model is kept as its id', async () => {
    const dir = claudeDir({ 'a.jsonl': [{ ...call('1'), message: { ...call('1').message, model: 'claude-nova-1[1m]' } }] });
    const r = await scan([dir], opts);
    assert.equal(r.rows[0]!.m, 'claude-nova-1');
    assert.equal(r.hourly[0]!.m, 'claude-nova-1');
});

test('a transcript that disappears after listing is skipped', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')], 'b.jsonl': [call('2')] });
    // the listing is done before scan() first awaits, so b.jsonl is listed and then gone
    const pending = scan([dir], opts);
    fs.rmSync(path.join(dir, PROJECT, 'b.jsonl'));
    const r = await pending;
    assert.equal(r.rows[0]!.t[T.calls], 1);
    assert.equal(r.files, 2);
});

test('any other read error is not swallowed', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')], 'x.jsonl': [call('2')] });
    const pending = scan([dir], opts);
    const x = path.join(dir, PROJECT, 'x.jsonl');
    fs.rmSync(x);
    fs.mkdirSync(x);
    await assert.rejects(pending, (e: NodeJS.ErrnoException) => e.code !== 'ENOENT');
});

test('transcripts in subfolders are found; other files are not read', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')], 'notes.txt': [call('2')] });
    fs.writeFileSync(path.join(dir, PROJECT, 'sess-1', 'subagents', 'agent-1.jsonl'), JSON.stringify(call('3', { isSidechain: true })) + '\n');
    const r = await scan([dir], opts);
    assert.equal(r.files, 2);
    assert.deepEqual(r.rows.map((row) => row.t[T.calls]), [1, 1]);
});

test('rate-limit events: one per limit period, at its first hit', async () => {
    const q = { quotaLimits: { rateLimitType: 'five_hour', status: 'rejected', resetsAt: 1788801600 } };
    const dir = claudeDir({
        'a.jsonl': [
            call('1', { ...q, timestamp: '2026-09-10T10:05:00.000Z' }),
            call('2', { ...q, timestamp: '2026-09-10T10:01:00.000Z' }),
            call('3', { ...q, timestamp: '2026-09-10T10:09:00.000Z' }),
        ],
    });
    assert.deepEqual((await scan([dir], opts)).limits, [{ ts: '2026-09-10T10:01:00.000Z', type: 'five_hour', status: 'rejected', resetsAt: 1788801600 }]);
});

test('rate-limit events without a reset time, and per account', async () => {
    const q = { quotaLimits: { rateLimitType: 'seven_day', status: 'allowed_warning' } };
    const dir = claudeDir({ 'a.jsonl': [{ ...q, timestamp: '2026-09-10T10:05:00.000Z' }, { ...q }] });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: 'a1' } });
    assert.deepEqual(r.limits, [{ ts: '2026-09-10T10:05:00.000Z', type: 'seven_day', status: 'allowed_warning', ac: 'a1' }]);
});

test("a folder's account goes on its rows, hours and limits", async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')] });
    const other = claudeDir({ 'a.jsonl': [call('2')] });
    const r = await scan([dir, other], { ...opts, folderAccount: { [dir]: 'a1' } });
    assert.deepEqual(r.rows.map((row) => row.ac).sort(), ['a1', undefined]);
    assert.deepEqual(r.hourly.map((h) => h.ac).sort(), ['a1', undefined]);
});

test('anonymized projects are hashed', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')] });
    const r = await scan([dir], { ...opts, anonymize: true });
    assert.equal(r.rows[0]!.p, anonymous('p', 'app'));
    assert.equal(r.sessions['sess-1']!.p, anonymous('p', 'app'));
});

test('branch, plain and anonymized', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', { gitBranch: 'main' }), call('2', { gitBranch: '' }), call('3', { gitBranch: 7 })] });
    const rows = (await scan([dir], opts)).rows;
    assert.deepEqual(rows.map((r) => [r.br, r.t[T.calls]]), [['main', 1], [undefined, 2]]);
    assert.ok(!('br' in rows[1]!));
    assert.equal((await scan([dir], { ...opts, anonymize: true })).rows[0]!.br, anonymous('b', 'main'));
});

test('plugin', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', { attributionPlugin: 'superpowers' }), call('2', { attributionPlugin: '' })] });
    assert.deepEqual((await scan([dir], opts)).rows.map((r) => r.pl), ['superpowers', undefined]);
});

test('geography: a region is kept, global and not_available are not', async () => {
    const dir = claudeDir({
        'a.jsonl': [call('1', {}, { inference_geo: 'us' }), call('5', {}, { inference_geo: '' }), call('2', {}, { inference_geo: 'global' }), call('3', {}, { inference_geo: 'not_available' }), call('4', {}, { inference_geo: 3 })],
    });
    const rows = (await scan([dir], opts)).rows;
    assert.deepEqual(rows.map((r) => [r.g, r.t[T.calls]]), [['us', 1], [undefined, 4]]);
    assert.ok(!('g' in rows[1]!));
});

test('two calls differing only in branch are two rows; hours never carry the new fields but their minutes', async () => {
    const dir = claudeDir({
        'a.jsonl': [route('login'), call('1', { gitBranch: 'main', attributionPlugin: 'p' }, { inference_geo: 'us' }), call('2', { gitBranch: 'dev', attributionPlugin: 'p' }, { inference_geo: 'us' })],
    });
    const r = await scan([dir], opts);
    assert.deepEqual(r.rows.map((row) => row.br), ['main', 'dev']);
    assert.equal(r.hourly.length, 1);
    assert.deepEqual(Object.keys(r.hourly[0]!).sort(), ['d', 'h', 'm', 't', 'um']);
});

test('credential from the route record before the call', async () => {
    const dir = claudeDir({ 'a.jsonl': [route('login'), call('1'), route('key'), call('2')] });
    assert.deepEqual((await scan([dir], opts)).rows.map((r) => [r.cr, r.t[T.calls]]), [['anthropic/login', 1], ['anthropic/key', 1]]);
});

test('credential from the route record only after the call', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1'), route('login'), route('key')] });
    assert.equal((await scan([dir], opts)).rows[0]!.cr, 'anthropic/login');
});

test('no route record: no credential', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')] });
    assert.ok(!('cr' in (await scan([dir], opts)).rows[0]!));
});

test('a route record missing a part, or with an empty one, is not read', async () => {
    const dir = claudeDir({
        'a.jsonl': [
            { type: 'api-request-route', credential: 'login', sessionId: 'sess-1' },
            { type: 'api-request-route', provider: 'bedrock', sessionId: 'sess-1' },
            route('', 'sess-1', 'bedrock'),
            route('login', 'sess-1', ''),
            call('1'),
        ],
    });
    assert.ok(!('cr' in (await scan([dir], opts)).rows[0]!));
});

test('a file holding two sessions: each takes its own route record', async () => {
    const dir = claudeDir({
        'a.jsonl': [route('login', 'sess-1'), route('key', 'sess-2', 'bedrock'), call('1'), call('2', { sessionId: 'sess-2' })],
    });
    const rows = (await scan([dir], opts)).rows;
    assert.deepEqual(rows.map((r) => [r.s, r.cr]), [['sess-1', 'anthropic/login'], ['sess-2', 'bedrock/key']]);
});

test("a file without a route record takes its session's from elsewhere when there is one value", async () => {
    const dir = claudeDir({ 'a.jsonl': [route('login'), call('1'), route('login')] });
    fs.writeFileSync(path.join(dir, PROJECT, 'sess-1', 'subagents', 'agent-1.jsonl'), JSON.stringify(call('2', { isSidechain: true })) + '\n');
    assert.deepEqual((await scan([dir], opts)).rows.map((r) => r.cr), ['anthropic/login', 'anthropic/login']);

    // two distinct values seen for the session: the subagent file cannot tell which
    fs.appendFileSync(path.join(dir, PROJECT, 'a.jsonl'), JSON.stringify(route('key')) + '\n');
    assert.deepEqual((await scan([dir], opts)).rows.map((r) => r.cr), ['anthropic/login', undefined]);
});

test('every per-call field comes from the copy that is kept', async () => {
    // b.jsonl's copy has more output; a.jsonl's and c.jsonl's lose to it, c's on a tie (the earlier copy wins)
    const dir = claudeDir({
        'a.jsonl': [route('key'), call('1', { gitBranch: 'old' }, { output_tokens: 5 })],
        'b.jsonl': [call('1', { gitBranch: 'new', attributionPlugin: 'p' }, { output_tokens: 300, inference_geo: 'eu' }), route('login')],
        'c.jsonl': [route('other'), call('1', { gitBranch: 'tie' }, { output_tokens: 300 })],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: 'a1' } });
    assert.equal(r.rows.length, 1);
    assert.deepEqual([r.rows[0]!.br, r.rows[0]!.pl, r.rows[0]!.g, r.rows[0]!.cr, r.rows[0]!.ac, r.rows[0]!.t[T.output]], ['new', 'p', 'eu', 'anthropic/login', 'a1', 300]);
    assert.equal(r.duplicates, 2);
});

// A Haiku 5.5 call whose prompt (input + cache writes + cache read) is exactly `prompt`: the cache is 50 + 1000
const haiku = (id: string, prompt: number, over: Record<string, unknown> = {}, usage: Record<string, unknown> = {}) => {
    const c = call(id, over, { input_tokens: prompt - 1050, ...usage });
    return { ...c, message: { ...c.message, model: 'claude-haiku-5-5' } };
};
const HAIKU = { 'claude-haiku-5-5': [100000] };

test('tier split: only prompts over the threshold go to hi, t keeps every call', async () => {
    const at = claudeDir({ 'a.jsonl': [haiku('1', 100000)] });
    const r = await scan([at], { ...opts, thresholds: HAIKU });
    assert.ok(!('hi' in r.rows[0]!), 'a prompt exactly at the threshold');
    assert.ok(!('hi' in r.hourly[0]!));

    const dir = claudeDir({ 'a.jsonl': [haiku('1', 100000), haiku('2', 100001), haiku('3', 450000)] });
    const { rows, hourly } = await scan([dir], { ...opts, thresholds: HAIKU });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.t[T.calls], 3);
    assert.equal(rows[0]!.t[T.input], 98950 + 98951 + 448950);
    // input, write5m, write1h, read, output of the two calls over 100,000, summed
    const over = [98951 + 448950, 0, 100, 2000, 200];
    assert.deepEqual(rows[0]!.hi, { '100000': over });
    assert.deepEqual(hourly[0]!.hi, { '100000': over });
});

test('tier split: each call goes to the highest threshold below its prompt only', async () => {
    const dir = claudeDir({ 'a.jsonl': [haiku('1', 150000), haiku('2', 250000)] });
    const r = await scan([dir], { ...opts, thresholds: { 'claude-haiku-5-5': [100000, 200000] } });
    assert.deepEqual(r.rows[0]!.hi, { '100000': [148950, 0, 50, 1000, 100], '200000': [248950, 0, 50, 1000, 100] });
});

test('tier split: fast mode is tiered by its own key', async () => {
    const dir = claudeDir({
        'a.jsonl': [haiku('1', 150000), haiku('2', 150000, {}, { speed: 'fast' }), haiku('3', 250000, {}, { speed: 'fast' })],
    });
    const r = await scan([dir], { ...opts, thresholds: { ...HAIKU, 'claude-haiku-5-5-fast': [200000] } });
    const std = r.rows.find((row) => !row.f)!, fast = r.rows.find((row) => row.f)!;
    assert.deepEqual(std.hi, { '100000': [148950, 0, 50, 1000, 100] });
    assert.deepEqual(fast.hi, { '200000': [248950, 0, 50, 1000, 100] });
    assert.equal(fast.t[T.calls], 2);
});

test('tier split: a model without thresholds, and an empty table', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', {}, { input_tokens: 450000 })] });
    assert.ok(!('hi' in (await scan([dir], { ...opts, thresholds: HAIKU })).rows[0]!));
    const tiered = claudeDir({ 'a.jsonl': [haiku('1', 450000)] });
    assert.ok(!('hi' in (await scan([tiered], opts)).rows[0]!));
});

test('tier split: cache writes split as in t, so t - hi is the untiered part', async () => {
    // the legacy combined counter is all 5m, as in t
    const dir = claudeDir({ 'a.jsonl': [haiku('1', 300000, {}, { cache_creation: undefined, cache_creation_input_tokens: 50 }), haiku('2', 90000)] });
    const row = (await scan([dir], { ...opts, thresholds: HAIKU })).rows[0]!;
    assert.deepEqual(row.hi, { '100000': [298950, 50, 0, 1000, 100] });
    assert.deepEqual(row.t.slice(0, 5).map((v, i) => v - row.hi!['100000']![i]!), [88950, 0, 50, 1000, 100]);
});

test('tier split: the pricer charges the higher Haiku price for exactly the calls over 100,000', async () => {
    const dir = claudeDir({ 'a.jsonl': [haiku('1', 100000), haiku('2', 100001), haiku('3', 40000)] });
    const r = await scan([dir], { ...opts, thresholds: tierThresholds(BUNDLED) });
    const snap = { schema: 4 as const, machine: 'm', updated: '2026-12-19', timezone: opts.timezone, ...r };
    const { rows, hours } = priceRows([snap], BUNDLED);
    // input, write5m, write1h, read, output of one call at a price
    const cost = (input: number, p: number[]) => (input * p[0]! + 50 * p[2]! + 1000 * p[3]! + 100 * p[4]!) / 1e6;
    const ordinary = BUNDLED.models['claude-haiku-5-5']!, tier = BUNDLED.tiers!['claude-haiku-5-5']![0]!.price;
    const expected = cost(98950, ordinary) + cost(98951, tier) + cost(38950, ordinary);
    assert.ok(Math.abs(rows[0]!.cost - expected) < 1e-12, `${rows[0]!.cost} vs ${expected}`);
    assert.ok(Math.abs(hours[0]!.cost - expected) < 1e-12);
});

test('tier split: hi comes from the kept copy only, in either file order', async () => {
    const big = haiku('1', 150000, {}, { output_tokens: 300 }), small = haiku('1', 50000, {}, { output_tokens: 100 });
    for (const [a, b] of [[big, small], [small, big]]) {
        const dir = claudeDir({ 'a.jsonl': [a!], 'b.jsonl': [b!] });
        const r = await scan([dir], { ...opts, thresholds: HAIKU });
        const kept = { '100000': [148950, 0, 50, 1000, 300] };
        assert.deepEqual([r.rows.length, r.rows[0]!.t[T.calls], r.rows[0]!.t[T.input]], [1, 1, 148950]);
        assert.deepEqual(r.rows[0]!.hi, kept);
        assert.deepEqual(r.hourly[0]!.hi, kept);
    }
});

test('minutes: an hour row holds the UTC minutes of its calls, by account; two UTC hours when a local hour spans them', async () => {
    const um = (...iso: string[]) => {
        const set: [number, string][] = [];
        for (const t of iso) addMinute(set, Date.parse(t));
        return set;
    };
    const dir = claudeDir({
        'a.jsonl': [
            call('1', { timestamp: '2026-09-10T10:52:10.000Z' }), call('2', { timestamp: '2026-09-10T10:05:00.000Z' }),
            call('3', { timestamp: '2026-09-10T10:52:50.000Z' }), call('3', { timestamp: '2026-09-10T10:53:00.000Z' }, { output_tokens: 1 }), // a partial copy
        ],
    });
    const r = await scan([dir], opts);
    assert.deepEqual(r.hourly.map((h) => [h.h, h.um]), [[13, um('2026-09-10T10:05:00Z', '2026-09-10T10:52:00Z')]]);
    // UTC+5:30: 15:15 and 15:45 local are 09:45 and 10:15 UTC
    const half = await scan([claudeDir({ 'a.jsonl': [call('1', { timestamp: '2026-09-10T10:15:00.000Z' }), call('2', { timestamp: '2026-09-10T09:45:00.000Z' })] })], { ...opts, timezone: 'Asia/Kolkata' });
    assert.deepEqual(half.hourly.map((h) => [h.h, h.um]), [[15, um('2026-09-10T09:45:00Z', '2026-09-10T10:15:00Z')]]);
    assert.equal(half.hourly[0]!.um!.length, 2);
    // the clocks go back at 03:00 in Berlin on 25 October: 02:30 comes twice, at 00:30 and 01:30 UTC
    const back = await scan([claudeDir({ 'a.jsonl': [call('1', { timestamp: '2026-10-25T00:30:00.000Z' }), call('2', { timestamp: '2026-10-25T01:30:00.000Z' })] })], { ...opts, timezone: 'Europe/Berlin' });
    assert.deepEqual(back.hourly.map((h) => [h.d, h.h, h.um!.length]), [['2026-10-25', 2, 2]]);
    assert.deepEqual(minutesOf(back.hourly[0]!.um!).map((m) => new Date(m * 6e4).toISOString()), ['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z']);
});
