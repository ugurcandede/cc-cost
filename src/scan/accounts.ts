import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOGINS_KEPT, type Login } from '../core/types.ts';

// Which Claude account a Claude Code folder is logged in to, and on which plan. Claude Code keeps the
// login in .claude.json: inside the folder when CLAUDE_CONFIG_DIR points at it, next to it (~/.claude.json)
// for the default ~/.claude. Only a hash of the account's ids and the plan leave this file: never the
// e-mail address or the name, which sit right beside them.

export interface Detected {
    id: string; // accountId of the login, else folderAccountId
    plan?: string; // key of PLANS, or a guess for Team (see planOf)
    folder: string; // the folder's own name, a fallback label: ".claude-work"
}

// The fields of .claude.json's oauthAccount that are read
export interface OAuthAccount {
    accountUuid?: string;
    organizationUuid?: string;
    organizationType?: string;
    organizationRateLimitTier?: string;
    userRateLimitTier?: string;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 10);

// A login's account: the same on every machine
export const accountId = (accountUuid: string, organizationUuid?: string) => 'a' + hash(`${accountUuid}|${organizationUuid ?? ''}`);

// A folder without a login (an API key, or never signed in) stands for the account. Nothing tells whether
// ".claude" on two machines is one account, so it is not merged across machines.
export const folderAccountId = (machine: string, folder: string) => 'd' + hash(`${machine}|${folder}`);

function loginFile(dir: string): string | undefined {
    const home = os.homedir();
    const candidates = [path.join(dir, '.claude.json')];
    if (path.resolve(dir) === path.resolve(home, '.claude')) candidates.push(path.join(home, '.claude.json'));
    return candidates.find((f) => fs.existsSync(f));
}

export function detectAccount(dir: string, machine: string): Detected {
    const folder = path.basename(path.resolve(dir));
    let o: OAuthAccount | undefined;
    try {
        const file = loginFile(dir);
        if (file) o = JSON.parse(fs.readFileSync(file, 'utf8')).oauthAccount;
    } catch {
        // unreadable or half-written: fall back to the folder
    }
    if (!o?.accountUuid) return { id: folderAccountId(machine, folder), folder };
    return { id: accountId(o.accountUuid, o.organizationUuid), plan: planOf(o), folder };
}

// Max and Pro are named outright. Team only says "Team"; a seat with Max 5x-level limits is most likely
// Premium, and the user confirms either way, since the price (or a sponsored seat) is not in the file.
export function planOf(o: OAuthAccount): string | undefined {
    const tier = `${o.organizationRateLimitTier ?? ''} ${o.userRateLimitTier ?? ''}`;
    switch (o.organizationType) {
        case 'claude_max':
            return /20x/.test(tier) ? 'max20x' : 'max5x';
        case 'claude_pro':
            return 'pro';
        case 'claude_team':
            return /max_(5|20)x/.test(o.userRateLimitTier ?? '') ? 'teamPremium' : 'teamStandard';
        default:
            return undefined;
    }
}

// The name a folder's login history goes under (Snapshot.logins): its own name and a short hash of its path, so it is the
// same whichever other folders are read, and two folders of one name (~/a/.claude, ~/b/.claude) stay apart. The path
// itself never leaves the machine.
const HASH = 6;
export const folderKey = (dir: string): string =>
    `${path.basename(path.resolve(dir))} (${createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, HASH)})`;
// The folder's name in a key, for a label
export const folderOfKey = (key: string): string => key.slice(0, -` (${'0'.repeat(HASH)})`.length);

// The history with each folder's current login added where it differs from the folder's last one. `current`: folder
// key (folderKey) -> account; `first`: folder key -> the earliest call after the previous sync, the new login's start
// (else `now`).
export function addLogins(logins: Record<string, Login[]>, current: Record<string, string>, first: Record<string, string>, now: string): Record<string, Login[]> {
    const out = { ...logins };
    for (const [folder, account] of Object.entries(current)) {
        const list = out[folder] ?? [];
        if (list.at(-1)?.account === account) continue;
        out[folder] = [...list, { at: first[folder] ?? now, account }].slice(-LOGINS_KEPT);
    }
    return out;
}
