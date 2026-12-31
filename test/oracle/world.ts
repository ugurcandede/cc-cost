import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../../src/cli/config.ts';
import { accountId } from '../../src/scan/accounts.ts';
import { cli, world, type CliOptions, type World } from '../cli/harness.ts';
import { tempDir } from '../tmp.ts';

// The oracle's two machines (test/fixtures/oracle/README.md), each synced once by cc-cost at its own time into one data
// folder, from a copy of the fixture's Claude Code folders; and the answers derive.mjs worked out for them.

export const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'oracle');
// the answers, plain JSON read field by field
export const E: any = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'expected.json'), 'utf8'));
export const TZ: string = E.meta.timezone;
export const NOW = new Date(E.meta.now);

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; // as the fixture writes them: 0xa1 → …000000000161
// The account ids cc-cost makes from the logins (src/scan/accounts.ts), by the names the configs give them
export const IDS: Record<string, string> = {
    Personal: accountId(uuid(0xa1), uuid(0xb1)),
    Work: accountId(uuid(0xa2), uuid(0xb2)),
    Club: accountId(uuid(0xa3), uuid(0xb3)),
    Solo: accountId(uuid(0xa4), uuid(0xb4)), // the resets/ fixture's
};
const META: Record<string, { name: string; plan: string }> = {
    Personal: { name: 'Personal', plan: 'max5x' },
    Work: { name: 'Work', plan: 'teamPremium' },
    Club: { name: 'Club', plan: 'free' },
    Solo: { name: 'Solo', plan: 'max5x' },
};
const accounts = (...names: string[]): Config['accounts'] => Object.fromEntries(names.map((n) => [IDS[n]!, META[n]!]));

export interface Oracle {
    data: string;
    desk: World;
    laptop: World;
    synced: { desk: string; laptop: string }; // what each machine's sync printed
}

// `deps`: for the runs that sync, e.g. the built page to write into the data folder
export async function oracle(deps?: CliOptions['deps']): Promise<Oracle> {
    const root = tempDir('cc-cost-oracle-');
    for (const m of ['desk', 'laptop']) fs.cpSync(path.join(FIXTURE, m), path.join(root, m), { recursive: true });
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    const machine = (name: string, folders: string[], names: string[]) => {
        const claudeDirs = folders.map((f) => path.join(root, name, f));
        return world({ data, claude: claudeDirs, config: { machine: name, timezone: TZ, claudeDirs, accounts: accounts(...names), setup: true } });
    };
    const desk = machine('desk', ['claude'], ['Personal', 'Work']);
    const laptop = machine('laptop', ['claude', 'claude-club'], ['Work', 'Club']);
    // the bare command: a sync, then the scan line and the summary
    const sync = async (w: World, at: string) => {
        const r = await cli(w, ['--offline'], { io: { now: () => new Date(at) }, deps });
        if (r.code !== 0) throw new Error(`sync failed: ${r.err}`);
        return r.out;
    };
    const synced = { desk: await sync(desk, E.meta.syncs.desk), laptop: await sync(laptop, E.meta.syncs.laptop) };
    return { data, desk, laptop, synced };
}

// The second, small fixture (expected.md §10): one machine, one account, limit resets and an unevenly shared hour
export const RESETS_NOW = new Date(E.resets.meta.now);
export async function resetsOracle(deps?: CliOptions['deps']) {
    const root = tempDir('cc-cost-oracle-resets-');
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    const machine = async (name: string) => {
        fs.cpSync(path.join(FIXTURE, 'resets', name), path.join(root, name), { recursive: true });
        const claudeDirs = [path.join(root, name, 'claude')];
        const w = world({ data, claude: claudeDirs, config: { machine: name, timezone: TZ, claudeDirs, accounts: accounts('Solo'), setup: true } });
        const r = await cli(w, ['--offline'], { io: { now: () => new Date(E.resets.meta.sync[name]) }, deps });
        if (r.code !== 0) throw new Error(`sync failed: ${r.err}`);
        return w;
    };
    await machine('solo');
    const w = await machine('solo-two'); // syncs last; either machine reads both
    const run = async (args: string[]) => {
        const out = await cli(w, [...args, '--no-sync', '--offline'], { io: { now: () => RESETS_NOW } });
        if (out.code !== 0) throw new Error(`${args.join(' ')} failed: ${out.err}`);
        return out.out;
    };
    return { data, w, run };
}

// A report at the oracle's now, from the data as synced
export async function report(w: World, args: string[]) {
    const r = await cli(w, [...args, '--no-sync', '--offline'], { io: { now: () => NOW } });
    if (r.code !== 0) throw new Error(`${args.join(' ')} failed: ${r.err}`);
    return r;
}
export const json = async (w: World, args: string[]): Promise<any> => JSON.parse((await report(w, [...args, '--json'])).out);

// ---------- comparing

// --json writes money and ratios at 4 places (src/reports/reports.ts round): equal when the oracle's value rounds to it
export const near = (actual: unknown, expected: number, what: string) =>
    assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= 5e-5 + 1e-9, `${what}: cc-cost ${String(actual)}, oracle ${expected}`);
export const same = (actual: unknown, expected: unknown, what: string) =>
    assert.ok(actual === expected, `${what}: cc-cost ${JSON.stringify(actual)}, oracle ${JSON.stringify(expected)}`);
