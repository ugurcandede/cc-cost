// Changes the user asks for by name: a machine's files forgotten, or moved to another name. Forgetting is the
// one operation that removes another machine's files.

import { isLegacy } from '../core/months.ts';
import type { Store } from '../store/store.ts';
import { ArchiveError, INDEX, decode, encode, headerPath, oldHeaderPath, pricesPath, validMachine } from './files.ts';
import { loadOwn, whole, type Own } from './load.ts';
import { indexText, snapshotFiles } from './merge.ts';

type Files = Map<string, string>;

// cc-cost.mjs files in the root naming this machine: by their host, else by their file name
function rootFiles(files: Files, name: string): string[] {
    return [...files].filter(([file, text]) => {
        if (file.includes('/') || !file.endsWith('.json')) return false;
        let v;
        try {
            v = JSON.parse(text);
        } catch {
            return false;
        }
        return isLegacy(v) && (typeof v.host === 'string' ? v.host : file.slice(0, -'.json'.length)) === name;
    }).map(([file]) => file);
}

// A machine's files in both forms, of those read
const machineFiles = (files: Files, name: string): string[] => [
    ...[...files.keys()].filter((f) => f === headerPath(name) || f === oldHeaderPath(name) || f.startsWith(`machines/${name}/`)),
    ...rootFiles(files, name),
];

// The files of `name` removed, then the index written if it changed. Returns the paths removed; with `dryRun`, the
// paths it would remove, and nothing is changed. A name no machine may have is refused: `index` names the list of machines.
export async function forgetMachine(store: Store, name: string, opts: { dryRun?: boolean } = {}): Promise<string[]> {
    if (!validMachine(name)) throw new ArchiveError('unknown', { machine: name });
    const files = await store.read({ own: name });
    const removed = machineFiles(files, name);
    if (!removed.length || opts.dryRun) return removed;
    await store.remove(removed);
    const index = indexText(new Map([...files].filter(([f]) => !removed.includes(f))));
    if (index !== files.get(INDEX)) await store.write(new Map([[INDEX, index]]));
    return removed;
}

// The id in a header of `name`, the new form's first; none when it cannot be read
function idOf(files: Files, name: string): unknown {
    const fresh = files.get(headerPath(name));
    try {
        const v = fresh !== undefined ? decode(headerPath(name), fresh) : JSON.parse(files.get(oldHeaderPath(name)) ?? '');
        return (v as { id?: unknown } | null)?.id;
    } catch {
        return undefined;
    }
}

// What a case- or normalization-insensitive volume (macOS's, Windows') takes for the same name
export const fold = (name: string) => name.normalize('NFC').toLowerCase();

// `from`'s files written under `to`, read back, then removed if `from` did not change meanwhile. A `to` with a header or root file is another machine,
// unless its id is `from`'s: a rename that stopped half-way, which this finishes. Stopped while removing `from`, its
// header is still there (removed last) and its months may not be: `to` was read back whole before, so what is left goes.
export async function renameMachine(store: Store, from: string, to: string): Promise<void> {
    if (!validMachine(to)) throw new ArchiveError('unknown', { machine: to });
    const files = await store.read({ own: from });
    const theirs = await store.read({ own: to });
    // Writing to a name another one's files are at would overwrite them, and removing `from` would remove `to`
    const names = [...files.keys()].map((f) => /^machines\/([^/]+)(?:\.cc-cost|\.json|\/.*)$/.exec(f)?.[1]);
    if (fold(from) === fold(to) || names.some((n) => n !== undefined && n !== to && fold(n) === fold(to)))
        throw new ArchiveError('exists', { machine: to });
    const taken = files.has(headerPath(to)) || files.has(oldHeaderPath(to)) || rootFiles(files, to).length > 0;
    const id = idOf(files, from);
    const same = taken && id !== undefined && idOf(files, to) === id;
    let own: Own | undefined;
    try {
        own = loadOwn(files, from);
    } catch (e) {
        if (!(e instanceof ArchiveError && e.kind === 'missing' && same)) throw e;
    }
    if (own && !own.snap) throw new ArchiveError('unknown', { machine: from });
    // Files under `to` with no header to say whose they are (another machine's months still arriving) are not overwritten
    if (!same && (taken || [...theirs.keys()].some((f) => f.startsWith(`machines/${to}/`)))) throw new ArchiveError('exists', { machine: to });

    const snap = own && whole(own);
    const out = snap ? snapshotFiles({ ...snap, machine: to }, files) : new Map<string, string>();
    const prices = files.get(pricesPath(from));
    if (prices !== undefined) {
        const text = encode(pricesPath(to), decode(pricesPath(from), prices));
        if (text !== files.get(pricesPath(to))) out.set(pricesPath(to), text);
    }
    // The headers last, the new one alone: while anything of `from` is left, its id marks the rename
    const last = [oldHeaderPath(from), headerPath(from)];
    const gone = machineFiles(files, from).sort((a, b) => last.indexOf(a) - last.indexOf(b));
    const index = indexText(new Map([...files, ...out].filter(([f]) => !gone.includes(f))));
    if (index !== files.get(INDEX)) out.set(INDEX, index);
    await store.write(out);

    const back = await store.read({ own: to });
    for (const [file, text] of out) if (back.get(file) !== text) throw new ArchiveError('readback', { file });
    // `from` synced meanwhile holds what `to` does not: it stays, and a re-run (one id) folds it in
    const held = (got: Files) => JSON.stringify(machineFiles(got, from).sort().map((f) => [f, got.get(f)]));
    if (held(await store.read({ own: from })) !== held(files)) throw new ArchiveError('readback', { machine: from });
    await store.remove(gone.filter((f) => f !== headerPath(from)));
    if (gone.includes(headerPath(from))) await store.remove([headerPath(from)]);
}
