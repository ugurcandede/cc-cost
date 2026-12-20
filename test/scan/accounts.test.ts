import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../tmp.ts';
import { fakeHome } from './home.ts';
import { accountId, detectAccount, folderAccountId, planOf } from '../../src/scan/accounts.ts';

// A Claude Code folder with the given .claude.json inside (an object is written as its oauthAccount)
function claudeDir(login?: object | string, name = '.claude-work'): string {
    const dir = path.join(tempDir('cc-cost-acct-'), name);
    fs.mkdirSync(path.join(dir, 'projects', 'app'), { recursive: true });
    if (login !== undefined)
        fs.writeFileSync(path.join(dir, '.claude.json'), typeof login === 'string' ? login : JSON.stringify({ oauthAccount: login, emailAddress: 'me@example.com' }));
    return dir;
}

const max5x = { accountUuid: 'u1', organizationUuid: 'o1', emailAddress: 'me@example.com', organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' };

test('plan from the login: Max, Pro, and a guess for Team', () => {
    assert.equal(planOf(max5x), 'max5x');
    assert.equal(planOf({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' }), 'max20x');
    assert.equal(planOf({ organizationType: 'claude_max', userRateLimitTier: 'default_claude_max_20x' }), 'max20x');
    assert.equal(planOf({ organizationType: 'claude_max' }), 'max5x');
    assert.equal(planOf({ organizationType: 'claude_pro' }), 'pro');
    // the Team seat seen on a real login: Max 5x-level limits, so most likely Premium
    assert.equal(planOf({ organizationType: 'claude_team', seatTier: 'team_tier_1', organizationRateLimitTier: 'default_raven', userRateLimitTier: 'default_claude_max_5x' } as object), 'teamPremium');
    assert.equal(planOf({ organizationType: 'claude_team', userRateLimitTier: 'default_claude_max_20x' }), 'teamPremium');
    assert.equal(planOf({ organizationType: 'claude_team', organizationRateLimitTier: 'default_raven' }), 'teamStandard');
    assert.equal(planOf({ organizationType: 'claude_team', userRateLimitTier: 'default_raven' }), 'teamStandard');
    assert.equal(planOf({ organizationType: 'something_new' }), undefined);
    assert.equal(planOf({}), undefined);
});

test('accountId and folderAccountId: 2.0\'s ids, for a login with and without an organization', () => {
    // pinned to what 2.0 wrote, so archived ids stay put
    assert.equal(accountId('u1', 'o1'), 'a258848084c');
    assert.equal(accountId('u1'), 'a33574bbebf');
    assert.equal(folderAccountId('pc', '.claude-work'), 'd36c48e5a70');
    assert.match(accountId('u1', 'o1'), /^a[0-9a-f]{10}$/);
    assert.match(folderAccountId('pc', '.claude'), /^d[0-9a-f]{10}$/);
});

test('account id: a hash of the login ids, never the e-mail, the same on every machine', (t) => {
    fakeHome(t);
    const a = detectAccount(claudeDir(max5x), 'pc');
    const again = detectAccount(claudeDir(max5x), 'mac');
    assert.deepEqual(a, { id: accountId('u1', 'o1'), plan: 'max5x', folder: '.claude-work' });
    assert.equal(a.id, again.id, 'same login in another folder or machine');
    assert.notEqual(detectAccount(claudeDir({ ...max5x, organizationUuid: 'o2' }), 'pc').id, a.id, 'another organization is another account');
    assert.ok(!JSON.stringify(a).includes('example.com'));
});

test('a login without an organization', (t) => {
    fakeHome(t);
    assert.deepEqual(detectAccount(claudeDir({ accountUuid: 'u1', organizationType: 'claude_pro' }), 'pc'), { id: accountId('u1'), plan: 'pro', folder: '.claude-work' });
});

test('a folder without a login stands for its own account, on its own machine', (t) => {
    fakeHome(t);
    const a = detectAccount(claudeDir(), 'pc');
    assert.deepEqual(a, { id: folderAccountId('pc', '.claude-work'), folder: '.claude-work' });
    assert.equal(detectAccount(claudeDir(), 'pc').id, a.id);
    assert.notEqual(detectAccount(claudeDir(), 'mac').id, a.id, 'the same folder name on another machine is not assumed to be the same account');
});

test('an unreadable login, or one without an account id, falls back to the folder', (t) => {
    fakeHome(t);
    const folder = { id: folderAccountId('pc', '.claude-work'), folder: '.claude-work' };
    assert.deepEqual(detectAccount(claudeDir('{"oauthAccount": {"accountUu'), 'pc'), folder, 'half-written');
    assert.deepEqual(detectAccount(claudeDir('{"primaryApiKey": "x"}'), 'pc'), folder, 'an API key, no oauthAccount');
    assert.deepEqual(detectAccount(claudeDir({ organizationUuid: 'o1' }), 'pc'), folder, 'no accountUuid');
});

test('the default ~/.claude keeps its login beside it, in ~/.claude.json', (t) => {
    const home = fakeHome(t);
    const dir = path.join(home, '.claude');
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    assert.deepEqual(detectAccount(dir, 'pc'), { id: folderAccountId('pc', '.claude'), folder: '.claude' });
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: max5x }));
    assert.equal(detectAccount(dir, 'pc').id, accountId('u1', 'o1'));
    assert.equal(detectAccount(dir + path.sep, 'pc').id, accountId('u1', 'o1'), 'a trailing separator');
    // a login inside the folder wins
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u2' } }));
    assert.equal(detectAccount(dir, 'pc').id, accountId('u2'));
    // another folder does not look at ~/.claude.json
    assert.equal(detectAccount(claudeDir(undefined, '.claude'), 'pc').id, folderAccountId('pc', '.claude'));
});
