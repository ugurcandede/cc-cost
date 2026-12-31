import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { headerPath, OVERRIDES, pricesPath } from '../../src/archive/files.ts';
import { REPORTS, TABLES } from '../../src/cli/commands/reports.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import { scan } from '../../src/scan/scan.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { cli, data20, snapshot, world, type CliOptions, type World } from './harness.ts';

const PAGE = fs.readFileSync(new URL('../fixtures/pricing-2026-12-19.md', import.meta.url), 'utf8');
const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
const offline = fill(en.pricesFallback, { reason: en.priceNote.offline, source: 'bundled', date: '2026-12-19' });
const unknown = fill(en.unknownModels, { list: 'claude-mystery-1' });

// This machine (3.0, synced by the run) with two priced calls and one of a model without a price, today and two days
// ago, and a rate-limit hit today; a 2.0 machine with one call a week ago
async function fixture(opts: Parameters<typeof world>[0] = {}) {
    const mystery = { ...call('3', { sessionId: 's3' }), message: { ...call('3').message, model: 'claude-mystery-1' } };
    const limit = { timestamp: '2026-09-12T08:30:00.000Z', sessionId: 's2', quotaLimits: { rateLimitType: 'five_hour', status: 'rejected', resetsAt: 1789228800 } };
    const mine = claudeDir({ 'a.jsonl': [call('1'), call('2', { sessionId: 's2', timestamp: '2026-09-12T08:00:00.000Z' }), mystery, limit] });
    const other = claudeDir({ 'b.jsonl': [call('9', { sessionId: 'old-s', timestamp: '2026-09-05T10:00:00.000Z' })] });
    return world({ claude: [mine], data: await data20('old-pc', other), ...opts });
}
const run = (w: World, argv: string[], opts?: CliOptions) => cli(w, [...argv, '--tz', 'UTC', '--offline'], opts);
const json = async (w: World, ...argv: string[]) => {
    const r = await run(w, [...argv, '--json']);
    assert.equal(r.code, 0, r.err);
    return JSON.parse(r.out);
};
const days = async (w: World, ...argv: string[]) => (await json(w, 'daily', '--no-sync', ...argv)).daily.map((d: { period: string }) => d.period);

test('every report as a table, JSON and CSV, over a 3.0 and a 2.0 machine', async () => {
    const w = await fixture();
    const first = await run(w, ['daily']);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /^Date .*\n─.*\n2026-09-05 .*\n2026-09-10 .*\n2026-09-12 /s);
    assert.ok(first.out.endsWith(offline + '\n' + unknown + '\n\n' + en.setupHint), first.out);
    for (const cmd of REPORTS) {
        const r = await run(w, [cmd, '--no-sync']);
        assert.equal(r.code, 0, `${cmd}: ${r.err}`);
        assert.match(r.out, /\$\d/, cmd);
        assert.ok(r.out.endsWith(en.setupHint), cmd);
        const j = await json(w, cmd, '--no-sync');
        assert.ok(!('totals' in j) || j.totals.calls === 3 || cmd === 'sessions' || cmd === 'blocks', cmd);
        if (!TABLES.includes(cmd)) continue;
        const csv = await run(w, [cmd, '--no-sync', '--csv']);
        assert.equal(csv.code, 0);
        assert.ok(!csv.out.includes(en.setupHint) && !csv.out.includes('─'), cmd);
        assert.ok(csv.out.split('\n').length >= 2, cmd);
    }
    assert.deepEqual((await json(w, 'machines', '--no-sync')).machines.map((m: { machine: string }) => m.machine).sort(), ['old-pc', 'test-host']);
    // each machine's accounts in its JSON; accounts --by-machine: a row per machine and account, as a table, JSON and CSV
    assert.deepEqual((await json(w, 'machines', '--no-sync')).machines.map((m: { accounts: unknown[] }) => m.accounts.length), [1, 1]);
    const byMachine = await json(w, 'accounts', '--no-sync', '--by-machine');
    assert.deepEqual(byMachine.accounts.map((a: { machine: string }) => a.machine).sort(), ['old-pc', 'test-host']);
    assert.equal(byMachine.totals.calls, 3);
    assert.match((await run(w, ['accounts', '--no-sync', '--by-machine'])).out, /^Machine +Account +Calls/);
    assert.match((await run(w, ['accounts', '--no-sync', '--by-machine', '--csv'])).out, /^Machine,Account,Calls,/);
    assert.equal((await json(w, 'models', '--no-sync')).totals.calls, 3);
    assert.match((await run(w, ['daily', '--no-sync', '--csv'])).out, /^Date,/);
    // plan: the account table and notes under the months in the terminal; CSV only the months
    const plan = await run(w, ['plan', '--no-sync']);
    assert.ok(plan.out.includes(en.plan.noPlan));
    assert.ok(!(await run(w, ['plan', '--no-sync', '--csv'])).out.includes(en.plan.noPlan));
    assert.ok('accounts' in (await json(w, 'plan', '--no-sync')));
    // blocks: one object per window, keyed by the column titles, and its start and end (two accounts: the 2.0 machine's is unknown)
    const window = (await json(w, 'blocks', '--no-sync'))[0];
    assert.deepEqual(Object.keys(window), ['Account', 'Start', 'End', 'Calls', 'Tokens', 'Cost', 'Limit hits', 'State', 'start', 'end']);
    assert.deepEqual([window.start, window.end], [window.Start, window.End]);
    assert.match(window.start, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    // breakdown: the models under each period
    assert.equal((await json(w, 'daily', '--no-sync', '--breakdown')).daily[0].models[0].model, 'claude-opus-5');
    assert.ok((await run(w, ['daily', '--no-sync', '--breakdown'])).out.includes('  └ claude-opus-5'));
    assert.match((await run(w, ['daily', '--no-sync', '--breakdown', '--csv'])).out, /^Date,Model,.*\n2026-09-05,claude-opus-5,/s);
});

test('an empty range says so, in every report', async () => {
    const w = await fixture();
    for (const cmd of REPORTS) {
        const r = await run(w, [cmd, '--since', '2027-01-01']);
        assert.equal(r.code, 0);
        assert.ok(r.out.startsWith(en.noData + '\n'), cmd);
    }
});

test('the filters', async () => {
    const w = await fixture();
    await run(w, ['sync']);
    assert.deepEqual(await days(w), ['2026-09-05', '2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--since', '2026-09-10'), ['2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--until', '2026-09-10'), ['2026-09-05', '2026-09-10']);
    assert.deepEqual(await days(w, '--last', '1'), ['2026-09-12'], 'today, by the clock of the run');
    assert.deepEqual(await days(w, '--last', '3'), ['2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--machine', 'old'), ['2026-09-05']);
    assert.deepEqual(await days(w, '--machine', 'nothing, test'), ['2026-09-10', '2026-09-12'], 'comma-separated');
    assert.deepEqual(await days(w, '--machine', 'old', '--machine', 'test'), ['2026-09-05', '2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--session', 's2'), ['2026-09-12']);
    assert.deepEqual(await days(w, '--model', 'opus'), ['2026-09-05', '2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--project', 'nothing'), []);
    assert.deepEqual(await days(w, '--account', 'nobody'), []);
    assert.deepEqual(await days(w, '--agent', 'main'), ['2026-09-05', '2026-09-10', '2026-09-12']);
    assert.deepEqual(await days(w, '--skill', 'x'), []);
    assert.deepEqual(await days(w, '--mcp', 'x'), []);
    assert.equal((await json(w, 'sessions', '--no-sync', '--limit', '1')).sessions.length, 1);
    assert.equal((await json(w, 'sessions', '--no-sync')).sessions.length, 3);
    assert.equal((await json(w, '--no-sync', '--machine', 'old')).totals.calls, 1, 'the bare command filters too');
    // blocks have hourly data only: the filters that cannot apply are named on stderr
    const blocks = await run(w, ['blocks', '--no-sync', '--project', 'app']);
    assert.equal(blocks.err, en.hourFilters);
    assert.equal((await run(w, ['blocks', '--no-sync', '--machine', 'old'])).err, '');
    // limit hits follow the machine and account filters
    const hits = async (...argv: string[]) => (await json(w, 'plan', '--no-sync', ...argv)).total.limitHits;
    assert.deepEqual([await hits(), await hits('--machine', 'test'), await hits('--machine', 'old'), await hits('--account', 'nobody')], [1, 1, 0, 0]);
    assert.equal((await json(w, 'insights', '--no-sync', '--session', 's2')).overview?.calls ?? 1, 1);
});

test('--last counts calendar days: across a change to summer time, two days are today and yesterday', async () => {
    // New York moved to summer time on 8 March 2026 at 02:00: that day had 23 hours. Now is 9 March, 00:30 EDT.
    const at = (id: string, timestamp: string) => call(id, { timestamp });
    const w = await world({ claude: [claudeDir({ 'a.jsonl': [at('1', '2026-03-07T20:00:00.000Z'), at('2', '2026-03-08T20:00:00.000Z')] })] });
    const now = new Date('2026-03-09T04:30:00Z');
    const nyDays = async (...argv: string[]) => {
        const r = await cli(w, ['daily', ...argv, '--tz', 'America/New_York', '--offline', '--json'], { io: { now: () => now } });
        assert.equal(r.code, 0, r.err);
        return JSON.parse(r.out).daily.map((d: { period: string }) => d.period);
    };
    assert.deepEqual(await nyDays(), ['2026-03-07', '2026-03-08']);
    assert.deepEqual(await nyDays('--no-sync', '--last', '2'), ['2026-03-08']);
});

test('a bad date or number, or --last with --since: a message naming it, exit 1, nothing synced', async () => {
    const w = await fixture();
    const before = snapshot(w.data);
    const refused = async (argv: string[], err: string) => assert.deepEqual(await run(w, argv), { code: 1, out: '', err });
    await refused(['daily', '--since', 'yesterday'], fill(en.badDate, { flag: '--since', value: 'yesterday' }));
    await refused(['daily', '--until', '2026/09/01'], fill(en.badDate, { flag: '--until', value: '2026/09/01' }));
    await refused(['daily', '--last', '0'], fill(en.badNumber, { flag: '--last', value: '0' }));
    await refused(['--last', 'x'], fill(en.badNumber, { flag: '--last', value: 'x' }));
    await refused(['sessions', '--limit', '1.5'], fill(en.badNumber, { flag: '--limit', value: '1.5' }));
    await refused(['daily', '--last', '2', '--since', '2026-09-01'], fill(en.conflict, { a: '--last', b: '--since' }));
    assert.deepEqual(snapshot(w.data), before);
});

test('--quiet prints nothing; --no-sync scans and writes nothing', async () => {
    const w = await fixture();
    for (const cmd of [...REPORTS, '']) assert.deepEqual(await run(w, [...(cmd ? [cmd] : []), '--quiet']), { code: 0, out: '', err: '' }, cmd);
    let scans = 0;
    const before = snapshot(w.data);
    for (const cmd of REPORTS) await run(w, [cmd, '--no-sync'], { deps: { scan: (d, o) => (scans++, scan(d, o)) } });
    assert.equal(scans, 0);
    assert.deepEqual(snapshot(w.data), before);
});

test("another machine's damaged file: the report prints and the file is named on stderr, also beside --json", async () => {
    const w = await fixture();
    await run(w, ['sync']); // before: on a first run a file nobody can read might be this machine's, which stops it
    fs.writeFileSync(path.join(w.data, 'machines', 'gone.cc-cost'), 'cut off');
    const line = fill(en.archiveError.damaged, { file: headerPath('gone') });
    const r = await run(w, ['daily']);
    assert.equal(r.code, 0);
    assert.match(r.out, /^Date /);
    assert.equal(r.err, line);
    const j = await run(w, ['--json']);
    assert.equal(JSON.parse(j.out).totals.calls, 3);
    assert.equal(j.err, line);
    assert.deepEqual(await run(w, ['daily', '--quiet']), { code: 0, out: '', err: '' });
});

test('the footer: price notes, own prices that do not read, models without a price, the setup hint, a newer version', async () => {
    const w = await fixture({ config: { setup: true } });
    const net = (page: string | Error, latest: string | Error) => async (url: string) => {
        const answer = url.startsWith('https://registry.npmjs.org/') ? (latest instanceof Error ? latest : JSON.stringify({ version: latest })) : page;
        if (answer instanceof Error) throw answer;
        return answer;
    };
    const online = (w: World, argv: string[], fetch: (url: string) => Promise<string>) =>
        cli(w, [...argv, '--tz', 'UTC', '--no-color'], { deps: { fetch } });

    // offline: the bundled table, and no registry asked
    let asked = 0;
    const r = await run(w, ['daily'], { deps: { fetch: async () => (asked++, '') } });
    assert.ok(r.out.endsWith(offline + '\n' + unknown), 'no setup hint once setup has run');
    assert.equal(asked, 0);

    // the page and the registry down
    const down = await online(w, ['models'], net(new Error('HTTP 503'), new Error('timeout')));
    assert.ok(down.out.endsWith(fill(en.pricesFallback, { reason: 'HTTP 503', source: 'bundled', date: '2026-12-19' }) + '\n' + unknown), down.out);

    // a page that does not parse; a newer version, asked once a day
    const newer = await online(w, ['models'], net('# nothing here', '9.0.0'));
    const notice = fill(en.update.available, { latest: '9.0.0', current: pkg.version });
    assert.ok(newer.out.endsWith(fill(en.pricesFallback, { reason: en.priceNote.models, source: 'bundled', date: '2026-12-19' }) + '\n' + unknown + '\n\n' + notice), newer.out);
    assert.ok((await online(w, ['models'], net('# nothing here', new Error('not asked again')))).out.endsWith(notice));

    // the page as it is: no note, the table saved by the sync; the same version: no notice
    const w2 = await fixture({ config: { setup: true } });
    const live = await online(w2, ['models'], net(PAGE, pkg.version));
    assert.ok(live.out.endsWith('\n' + unknown), live.out);
    assert.ok(fs.existsSync(path.join(w2.data, ...pricesPath('test-host').split('/'))));

    // own prices that do not read
    fs.writeFileSync(path.join(w.data, OVERRIDES), 'cut off');
    assert.ok((await run(w, ['models', '--no-sync'])).out.endsWith(offline + '\n' + en.badOverrides + '\n' + unknown));

    // none of it under JSON or CSV
    for (const argv of [['models', '--json'], ['models', '--csv']]) {
        const out = (await run(w, [...argv, '--no-sync'])).out;
        assert.ok(!out.includes(en.badOverrides) && !out.includes(unknown), argv.join(' '));
    }
});

test('in color, the setup hint is dimmed and the update notice yellow', async () => {
    const w = await fixture();
    const fetch = async (url: string) => (url.startsWith('https://registry.npmjs.org/') ? JSON.stringify({ version: '9.0.0' }) : PAGE);
    const r = await cli(w, ['models', '--tz', 'UTC'], { deps: { fetch }, io: { color: true } });
    assert.ok(r.out.includes('\x1b[2m' + en.setupHint + '\x1b[22m'));
    assert.ok(r.out.endsWith('\x1b[33m' + fill(en.update.available, { latest: '9.0.0', current: pkg.version }) + '\x1b[39m'));
});

test('blocks: windows to the minute from every hour, whatever the filters; JSON start and end with their minutes', async () => {
    const sonnet = { ...call('2', { timestamp: '2026-09-12T10:30:00.000Z' }), message: { ...call('2').message, model: 'claude-sonnet-5' } };
    const w = await world({ claude: [claudeDir({ 'a.jsonl': [call('1', { timestamp: '2026-09-12T08:52:30.000Z' }), sonnet] })] });
    const all = await json(w, 'blocks');
    assert.deepEqual(all.map((b: Record<string, unknown>) => [b.start, b.end, b.Calls]), [['2026-09-12 08:52', '2026-09-12 13:52', 2]]);
    const some = await json(w, 'blocks', '--no-sync', '--model', 'sonnet');
    assert.deepEqual(some.map((b: Record<string, unknown>) => [b.start, b.end, b.Calls]), [['2026-09-12 08:52', '2026-09-12 13:52', 1]]);
});
