import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scan, type ScanResult } from '../../src/scan/scan.ts';
import { accountId, addLogins, folderKey, folderOfKey } from '../../src/scan/accounts.ts';
import { LOGINS_KEPT, T } from '../../src/core/types.ts';
import { call, claudeDir, owner } from './transcripts.ts';
import { tempDir } from '../tmp.ts';

const opts = { timezone: 'Europe/Istanbul', anonymize: false, thresholds: {} };
const A = accountId('ua', 'oa'), C = accountId('uc', 'oc');
const B = 'aB'; // the folder's current login
const STORED = 'aStored';

// The account of each session's rows, by session and agent
const accounts = (r: ScanResult) => {
    const out: Record<string, string | undefined> = {};
    for (const row of r.rows) out[`${row.s}:${row.a ?? 'main'}`] = row.ac;
    return out;
};

const limit = (ts: string, sessionId?: string) => ({ timestamp: ts, sessionId, quotaLimits: { rateLimitType: 'five_hour', status: 'rejected', resetsAt: Date.parse(ts) / 1000 } });

test("Review Focus #1: a session's calls stay with its owner after the folder logs in to another account", async () => {
    const dir = claudeDir({
        'a.jsonl': [owner('ua', 'sess-1', 'oa'), call('1'), call('2')],
        'sess-1/subagents/agent-1.jsonl': [call('3', { isSidechain: true })],
        'b.jsonl': [call('4', { sessionId: 's2' })],
        'c.jsonl': [call('5', { sessionId: 's3' })],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { s2: STORED } });
    assert.deepEqual(accounts(r), { 'sess-1:main': A, 'sess-1:subagent': A, 's2:main': STORED, 's3:main': B });
    assert.deepEqual(Object.fromEntries(r.hourly.map((h) => [h.ac, h.t[T.calls]])), { [A]: 3, [B]: 1, [STORED]: 1 });
});

test('Review Focus #2: two owners in one file; a call takes the one before it, else the first', async () => {
    const dir = claudeDir({
        'a.jsonl': [call('0', { timestamp: '2026-09-10T09:00:00.000Z' }), owner('ua', 'sess-1', 'oa'), call('1'), owner('uc', 'sess-1', 'oc'), call('2', { timestamp: '2026-09-10T11:00:00.000Z' })],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B } });
    assert.deepEqual(r.rows.map((row) => [row.ac, row.t[T.calls]]), [[A, 2], [C, 1]]);
});

test('a file holding two sessions: each keeps its own owner', async () => {
    const dir = claudeDir({ 'a.jsonl': [owner('ua', 'sess-1', 'oa'), owner('uc', 's2', 'oc'), call('1'), call('2', { sessionId: 's2' })] });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B } });
    assert.deepEqual(accounts(r), { 'sess-1:main': A, 's2:main': C });
});

test('a session with two owners in other files: a file without one cannot tell, and falls to stored, else the folder', async () => {
    const dir = claudeDir({
        'a.jsonl': [owner('ua', 'sess-1', 'oa'), call('1')],
        'b.jsonl': [owner('uc', 'sess-1', 'oc'), call('2', { gitBranch: 'b' })],
        'c.jsonl': [call('3', { gitBranch: 'c' })],
    });
    const byBranch = (r: ScanResult) => r.rows.map((row) => [row.br, row.ac]);
    assert.deepEqual(byBranch(await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { 'sess-1': STORED } })), [[undefined, A], ['b', C], ['c', STORED]]);
    assert.deepEqual(byBranch(await scan([dir], { ...opts, folderAccount: { [dir]: B } })), [[undefined, A], ['b', C], ['c', B]]);
});

test('owner records without an account are ignored; without an organization they hash with an empty one', async () => {
    const dir = claudeDir({
        'a.jsonl': [owner(undefined), owner(''), call('1')],
        'b.jsonl': [owner('ua', 's2'), call('2', { sessionId: 's2' })],
        // no session on either: the call takes the folder's account, never a session-less owner
        'c.jsonl': [{ ...owner('uc', 'x', 'oc'), sessionId: undefined }, call('3', { sessionId: undefined })],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B } });
    const noOrg = 'a' + createHash('sha256').update('ua|').digest('hex').slice(0, 10);
    assert.deepEqual(accounts(r), { 'sess-1:main': B, 's2:main': noOrg, ':main': B });
    assert.deepEqual(r.owners, { [noOrg]: path.basename(dir), [C]: path.basename(dir) });
});

test('no owner, nothing stored and no folder account: no account', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1')] });
    const r = await scan([dir], opts);
    assert.ok(!('ac' in r.rows[0]!));
    assert.deepEqual(r.owners, {});
});

test('limit events follow the same rule; one without a session takes the folder', async () => {
    const dir = claudeDir({
        'a.jsonl': [limit('2026-09-10T10:00:00.000Z', 'sess-1'), owner('ua', 'sess-1', 'oa'), limit('2026-09-10T12:00:00.000Z')],
        'b.jsonl': [limit('2026-09-10T14:00:00.000Z', 's2')],
        'c.jsonl': [limit('2026-09-10T16:00:00.000Z', 's3')],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { s2: STORED } });
    assert.deepEqual(r.limits.map((l) => [l.ts.slice(11, 13), l.ac]), [['10', A], ['12', B], ['14', STORED], ['16', B]]);
});

test('Review Focus #4: a message copied into files of different owners takes the owner of the kept copy', async () => {
    for (const [small, big] of [['a.jsonl', 'b.jsonl'], ['b.jsonl', 'a.jsonl']]) {
        const dir = claudeDir({
            [small!]: [owner('ua', 'sess-1', 'oa'), call('1', {}, { output_tokens: 5 })],
            [big!]: [owner('uc', 'sess-1', 'oc'), call('1', {}, { output_tokens: 300 })],
        });
        const r = await scan([dir], { ...opts, folderAccount: { [dir]: B } });
        assert.deepEqual(r.rows.map((row) => [row.ac, row.t[T.output]]), [[C, 300]]);
        assert.deepEqual(r.hourly.map((h) => h.ac), [C]);
    }
});

test('owners: each account seen in an owner record, with the first folder it was seen in', async () => {
    const one = claudeDir({ 'a.jsonl': [owner('ua', 'sess-1', 'oa')] });
    const two = claudeDir({ 'a.jsonl': [owner('ua', 's2', 'oa'), owner('uc', 's2', 'oc')] });
    const r = await scan([one, two], opts);
    assert.deepEqual(r.owners, { [A]: path.basename(one), [C]: path.basename(two) });
});

test("a call without a session takes the folder's account, never one stored or owned under no session", async () => {
    const dir = claudeDir({ 'a.jsonl': [{ ...owner('ua', '', 'oa') }, call('1', { sessionId: '' }), call('2', { sessionId: undefined, gitBranch: 'x' })] });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { '': STORED } });
    assert.deepEqual(r.rows.map((row) => row.ac), [B, B]);
});

test("a limit line with a null or empty session takes the folder's account", async () => {
    const dir = claudeDir({
        'a.jsonl': [{ ...owner('ua', '', 'oa') }, { ...owner('uc', 'null', 'oc') }, { ...limit('2026-09-10T10:00:00.000Z'), sessionId: null }, limit('2026-09-10T12:00:00.000Z', '')],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { '': STORED, null: STORED } });
    assert.deepEqual(r.limits.map((l) => l.ac), [B, B]);
});

// ---------- the folders' logins over time

const X = 'aX', Y = 'aY';
const at = (h: number) => `2026-09-10T${String(h).padStart(2, '0')}:00:00.000Z`;
const hist = (dir: string, logins: { at: string; account: string }[], current: Record<string, string> = {}, since?: string) =>
    ({ logins: { [folderKey(dir)]: logins }, current, since, now: '2026-09-12T12:00:00.000Z' });

test('a session with no owner record whose calls straddle a login change splits between the two accounts at the change', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', { timestamp: at(9) }), call('2', { timestamp: at(11) }), call('3', { timestamp: at(13) })] });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { 'sess-1': STORED }, history: hist(dir, [{ at: at(8), account: X }, { at: at(11), account: Y }]) });
    // the change's own time counts as the new login's
    assert.deepEqual(Object.fromEntries(r.hourly.map((h) => [h.h, h.ac])), { 12: X, 14: Y, 16: Y });
    assert.deepEqual(r.rows.map((row) => [row.ac, row.t[T.calls]]), [[X, 1], [Y, 2]]);
});

test('logins: owner records still win; calls before the first login keep the stored account, else the folder\'s; limits too', async () => {
    const dir = claudeDir({
        'a.jsonl': [owner('ua', 'sess-1', 'oa'), call('1', { timestamp: at(12) }), limit(at(12), 'sess-1')],
        'b.jsonl': [call('2', { sessionId: 's2', timestamp: at(9) }), call('3', { sessionId: 's2', timestamp: at(12) }), limit(at(9), 's2'), limit(at(13), 's2')],
        'c.jsonl': [call('4', { sessionId: 's3', timestamp: at(9) }), call('5', { sessionId: undefined, timestamp: at(9) }), call('6', { sessionId: undefined, timestamp: at(12), gitBranch: 'x' })],
    });
    const r = await scan([dir], { ...opts, folderAccount: { [dir]: B }, stored: { s2: STORED }, history: hist(dir, [{ at: at(10), account: X }]) });
    const by = (s: string, branch?: string) => r.rows.find((row) => row.s === s && row.br === branch)!;
    assert.equal(r.rows.find((row) => row.s === 'sess-1')!.ac, A);
    assert.deepEqual(r.rows.filter((row) => row.s === 's2').map((row) => row.ac), [STORED, X]);
    assert.equal(r.rows.find((row) => row.s === 's3')!.ac, B);
    assert.deepEqual([by('').ac, by('', 'x').ac], [B, X], 'without a session: the history, else the folder');
    assert.deepEqual(r.limits.map((l) => [l.ts.slice(11, 13), l.ac]).sort(), [['09', STORED], ['12', A], ['13', X]]);
});

test('logins: a folder\'s current login joins its history at its earliest call after the previous sync, else now', async () => {
    const dir = claudeDir({ 'a.jsonl': [call('1', { timestamp: at(9) }), call('2', { timestamp: at(13) }), call('3', { timestamp: at(11) })] });
    const name = folderKey(dir);
    const scanWith = (logins: { at: string; account: string }[], since?: string) =>
        scan([dir], { ...opts, folderAccount: { [dir]: Y }, history: hist(dir, logins, { [name]: Y }, since) });
    // after the sync at 10:00: from the call at 11:00, which goes to the new login
    const r = await scanWith([{ at: at(8), account: X }], at(10));
    assert.deepEqual(r.logins, { [name]: [{ at: at(8), account: X }, { at: at(11), account: Y }] });
    assert.deepEqual(r.rows.map((row) => [row.ac, row.t[T.calls]]), [[X, 1], [Y, 2]]);
    // no call since: now
    assert.deepEqual((await scanWith([{ at: at(8), account: X }], at(14))).logins[name]!.at(-1), { at: '2026-09-12T12:00:00.000Z', account: Y });
    // no sync before: every call
    assert.deepEqual((await scanWith([])).logins, { [name]: [{ at: at(9), account: Y }] });
    // the same login: nothing added
    assert.deepEqual((await scanWith([{ at: at(8), account: Y }], at(10))).logins, { [name]: [{ at: at(8), account: Y }] });
    // without a history: none
    assert.deepEqual((await scan([dir], opts)).logins, {});
});

test('addLogins: only a change is added, other folders kept, each folder capped at the newest 500', () => {
    const many = Array.from({ length: LOGINS_KEPT }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 36e5).toISOString(), account: i % 2 ? X : Y }));
    const out = addLogins({ a: many, b: [{ at: at(1), account: X }] }, { a: Y, c: X }, { c: at(5) }, at(20));
    assert.equal(out.a!.length, LOGINS_KEPT);
    assert.deepEqual(out.a!.at(-1), { at: at(20), account: Y });
    assert.deepEqual(out.a![0], many[1], 'the oldest dropped');
    assert.deepEqual(out.b, [{ at: at(1), account: X }]);
    assert.deepEqual(out.c, [{ at: at(5), account: X }]);
});

test('folderKey: the folder\'s name and a short hash of its path, the same whatever else is read; never the path', () => {
    const one = path.join(tempDir(), '.claude'), two = path.join(tempDir(), '.claude'), odd = path.join(tempDir(), 'my (abcdef)');
    assert.match(folderKey(one), /^\.claude \([0-9a-f]{6}\)$/);
    assert.notEqual(folderKey(one), folderKey(two));
    assert.equal(folderKey(one), folderKey(path.join(one, '..', '.claude')));
    assert.ok(!folderKey(one).includes(path.dirname(one)));
    // the name back from the key, also one that itself ends like a hash
    assert.deepEqual([folderOfKey(folderKey(one)), folderOfKey(folderKey(odd))], ['.claude', 'my (abcdef)']);
});

test('two folders of one name keep a history each', async () => {
    const a = claudeDir({ 'a.jsonl': [call('1', { timestamp: at(9) })] }), b = claudeDir({ 'b.jsonl': [call('2', { sessionId: 's2', timestamp: at(9) })] });
    // claudeDir makes folders of different names: give both the same one
    const same = (dir: string) => {
        const to = path.join(tempDir(), '.claude');
        fs.cpSync(dir, to, { recursive: true });
        return to;
    };
    const [x, y] = [same(a), same(b)];
    const r = await scan([x, y], { ...opts, folderAccount: { [x]: X, [y]: Y }, history: { logins: {}, current: { [folderKey(x)]: X, [folderKey(y)]: Y }, now: at(20) } });
    assert.deepEqual(r.logins, { [folderKey(x)]: [{ at: at(9), account: X }], [folderKey(y)]: [{ at: at(9), account: Y }] });
    // one of them alone: the same key, its history found
    const alone = await scan([x], { ...opts, folderAccount: { [x]: Y }, history: { logins: r.logins, current: { [folderKey(x)]: Y }, since: at(20), now: at(21) } });
    assert.deepEqual(alone.logins[folderKey(x)], [{ at: at(9), account: X }, { at: at(21), account: Y }]);
    assert.deepEqual(alone.rows.map((row) => row.ac), [X], 'its call keeps the login of its time');
    assert.deepEqual(r.rows.map((row) => [row.s, row.ac]).sort(), [['s2', Y], ['sess-1', X]]);
});
