// Paths in a store are relative and POSIX, so the same text names a file in a folder, in a tar and on a server.

import { validPath } from '../core/files.ts';
import type { Selection } from './store.ts';

// Which paths are valid is in src/core/files.ts, which the page shares
export { validPath };

export function checkPath(p: string): string {
    if (!validPath(p)) throw new Error(`bad path: ${JSON.stringify(p)}`);
    return p;
}

// What a machine reads of the archive: all but other machines' month folders and the page's assets.
// Every machine's prices file is read, since readers take the newest table among all machines.
export function isOwn(p: string, machine: string): boolean {
    if (p.startsWith('dashboard/')) return false;
    const m = /^machines\/([^/]+)\/(.+)$/.exec(p);
    return !m || m[1] === machine || m[2] === 'prices.cc-cost';
}

// The copies a conversion keeps of a machine's 2.0 files: never data, so neither `all` nor `own` reads them
export const isBackup = (p: string): boolean => /^backup(\/|$)/.test(p);

export const selects = (selection: Selection, p: string): boolean =>
    isBackup(p) ? selection === 'backup' : selection === 'all' || (selection !== 'backup' && isOwn(p, selection.own));
