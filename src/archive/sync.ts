// A machine's sync through a store: its files loaded strictly, merged with a scan and written back. Its 2.0 files
// are converted on the way, and removed only once what replaces them and a copy of each were written and read back,
// and only if they still hold what was read.

import { localClock } from '../core/aggregate.ts';
import type { Snapshot } from '../core/types.ts';
import type { Store } from '../store/store.ts';
import { ArchiveError, INDEX, OLD_PRICING, OVERRIDES, encode, validMachine } from './files.ts';
import { checkId } from './identity.ts';
import { nonEmpty } from './prices.ts';
import { loadOwn, whole } from './load.ts';
import { indexText, merge, snapshotFiles, type Meta, type Scanned } from './merge.ts';

export interface SyncInput extends Omit<Meta, 'now'> {
    scan: (own: Snapshot | undefined) => Promise<Scanned>; // called once, with what is stored
    safeFrom: string;
    now?: Date;
    configOverrides?: Record<string, number[]>; // cc-cost 1.x's, from the config
    carriesOverrides?: boolean; // the run writes pricing.cc-cost after the sync (loadPrices' carry)
}
export interface SyncOutcome {
    snap: Snapshot;
    written: string[];
    removed: string[];
}

// The user's prices kept in 2.0's pricing.json; a file that does not parse has none
function oldOverrides(text: string | undefined): unknown {
    try {
        return JSON.parse(text ?? '')?.overrides;
    } catch {
        return undefined;
    }
}

// Where the old files' copies go: backup/<date>/ by their own paths, or <date>-2, -3 … when a folder holds one of
// them with other text (an earlier conversion that day), which is never overwritten
function backupFolder(old: Map<string, string>, saved: Map<string, string>, date: string): string {
    for (let n = 1; ; n++) {
        const folder = `backup/${n === 1 ? date : `${date}-${n}`}/`;
        if ([...old].every(([file, text]) => (saved.get(folder + file) ?? text) === text)) return folder;
    }
}

export async function syncArchive(store: Store, input: SyncInput): Promise<SyncOutcome> {
    const { scan, safeFrom, now = new Date(), configOverrides, carriesOverrides, ...rest } = input;
    const meta: Meta = { ...rest, now };
    if (!validMachine(meta.machine)) throw new ArchiveError('unknown', { machine: meta.machine });
    const files = await store.read({ own: meta.machine });
    const own = loadOwn(files, meta.machine);
    checkId(own.snap, meta.id);
    // The user's prices are carried over here at the conversion, from pricing.json or else a 1.x config. Every sync
    // after it copies pricing.json's into a missing pricing.cc-cost too, outside this function: loadPrices
    // (prices.ts) returns them as `carry`, which cli/data.ts writes after the sync
    const overrides = own.oldFiles.length && !files.has(OVERRIDES) ? nonEmpty(oldOverrides(files.get(OLD_PRICING))) ?? nonEmpty(configOverrides) : undefined;
    // The header says whether pricing.cc-cost is there once this run is done, so the page asks for it only then
    meta.pricing = files.has(OVERRIDES) || !!overrides || !!carriesOverrides;
    // Rows only the old files hold (a 2.0 run after the conversion) are in what is written before those files go
    const base = whole(own);
    const next = merge(base, await scan(base), safeFrom, meta);

    const out = snapshotFiles(next, files);
    if (overrides) out.set(OVERRIDES, encode(OVERRIDES, { overrides }));
    const after = new Map([...files, ...out]);
    for (const file of own.oldFiles) after.delete(file);
    const index = indexText(after);
    if (index !== files.get(INDEX)) out.set(INDEX, index);
    await store.write(out);

    if (own.oldFiles.length) {
        const back = await store.read({ own: meta.machine });
        for (const [file, text] of out) if (back.get(file) !== text) throw new ArchiveError('readback', { file });
        const old = new Map(own.oldFiles.map((file) => [file, files.get(file)!]));
        const saved = await store.read('backup');
        const folder = backupFolder(old, saved, localClock(meta.timezone)(now.toISOString()).d);
        const copies = new Map([...old].map(([file, text]) => [folder + file, text]));
        await store.write(new Map([...copies].filter(([file]) => !saved.has(file)))); // one already there has the same text
        const kept = await store.read('backup');
        for (const [file, text] of copies) if (kept.get(file) !== text) throw new ArchiveError('readback', { file });
        // A 2.0 copy that saved meanwhile changed or added an old file: nothing goes, and the next run converts its text
        const last = await store.read({ own: meta.machine });
        const changed = [...own.oldFiles, ...loadOwn(last, meta.machine).oldFiles].find((file) => last.get(file) !== files.get(file));
        if (changed) throw new ArchiveError('readback', { file: changed });
        await store.remove(own.oldFiles);
    }
    return { snap: next, written: [...out.keys()], removed: own.oldFiles };
}
