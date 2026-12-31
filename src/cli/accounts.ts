// How an account reads in `status` and in the questions of `setup` and `config`: its name and its plan.
import { accountLabel, accountsOf } from '../core/aggregate.ts';
import { isBetaPlan, PLAN_NAMES } from '../core/plans.ts';
import type { AccountMeta, Snapshot } from '../core/types.ts';
import type { Dict } from '../i18n/index.ts';
import { detectAccount, type Detected } from '../scan/accounts.ts';
import type { Config } from './config.ts';
import { beta, type Painter } from './format.ts';

export interface NamedAccount extends Detected {
    dir: string;
    name: string;
}

// The accounts behind the folders, once each, named as given here, else on another machine, else by the folder
export function namedAccounts(dirs: string[], machine: string, snaps: Snapshot[], given: Config['accounts']): NamedAccount[] {
    const known = accountsOf(snaps);
    const seen = new Map<string, NamedAccount>();
    for (const dir of dirs) {
        const a = detectAccount(dir, machine);
        if (!seen.has(a.id)) seen.set(a.id, { ...a, dir, name: given?.[a.id]?.name ?? known.get(a.id)?.name ?? accountLabel(a.id, { folder: a.folder }) });
    }
    return [...seen.values()];
}

// How an account's plan reads: "Max 5x", "Team Premium beta", "Sponsored / free", "Team Premium · $100"; a plan key
// it does not know as it is
export function planText(t: Dict, paint: Painter, a: Pick<AccountMeta, 'plan' | 'price'>): string {
    if (!a.plan && a.price === undefined) return '–';
    if (a.plan === 'free') return t.setup.sponsored;
    const name = a.plan && (PLAN_NAMES[a.plan] ?? a.plan) + (isBetaPlan(a.plan) && a.price === undefined ? ' ' + beta(paint) : '');
    return [name, a.price !== undefined && '$' + a.price].filter(Boolean).join(' · ');
}
