// An in-memory Store for tests: a Map, a log of the paths written in order, and hooks to change a write,
// stop a write at a path (a run interrupted there) or fail a read.

import { checkPath, selects } from '../../src/store/paths.ts';
import type { Selection, Store } from '../../src/store/store.ts';

export interface MemoryStore extends Store {
    files: Map<string, string>;
    log: string[]; // paths written, in order
    corrupt?: (path: string, text: string) => string; // what is stored instead of text
    stopAt?: string; // writing this path throws, before it is stored
    failRead?: number; // the read with this number, counted from 1, throws
}

export function memoryStore(files = new Map<string, string>()): MemoryStore {
    let reads = 0;
    const store: MemoryStore = {
        where: 'memory',
        files,
        log: [],
        async read(selection: Selection) {
            if (++reads === store.failRead) throw new Error('read failed');
            return new Map([...store.files].filter(([p]) => selects(selection, p)));
        },
        async write(out: Map<string, string>) {
            for (const p of out.keys()) checkPath(p);
            for (const [p, text] of out) {
                if (p === store.stopAt) throw new Error(`stopped at ${p}`);
                store.files.set(p, store.corrupt ? store.corrupt(p, text) : text);
                store.log.push(p);
            }
        },
        async remove(paths: string[]) {
            for (const p of paths) store.files.delete(checkPath(p));
        },
    };
    return store;
}
