// A machine's identity: the name frozen on its first 3.0 sync, and the id that stops two machines sharing one name.

import { randomUUID } from 'node:crypto';
import { EXT } from '../core/container.ts';
import { UNKNOWN, type Snapshot } from '../core/types.ts';
import type { Store } from '../store/store.ts';
import { ArchiveError, asMonth, decode, headerPath, hostMachine, oldHeaderPath, validMachine } from './files.ts';
import { loadArchive } from './load.ts';

// Month files of a name with no header in either form (a sync service still copying it) are no machine to
// loadArchive: the first name by name whose rows hold a wanted session. One that cannot be read throws: whose it
// is is unknown. A known machine's leftover months are not read.
function headerless(files: Map<string, string>, wanted: Set<string>): string | undefined {
    let found: string | undefined;
    for (const [file, text] of files) {
        const m = /^machines\/([^/]+)\/\d{4}-(?:0[1-9]|1[0-2])(\.cc-cost|\.json)$/.exec(file);
        if (!m || !validMachine(m[1]!)) continue;
        const name = m[1]!;
        const fresh = m[2] === EXT;
        if (files.has(headerPath(name)) || files.has(oldHeaderPath(name))) continue;
        let v: unknown;
        if (fresh) v = decode(file, text);
        else
            try {
                v = JSON.parse(text);
            } catch {
                throw new ArchiveError('damaged', { file });
            }
        if (asMonth(file, v).rows.some((r) => wanted.has(r.s)) && (found === undefined || name < found)) found = name;
    }
    return found;
}

// The machine already holding this scan's sessions (a hostname that was wrong once must not make a second one): the
// latest updated (a 2.0 header without a date the oldest), then the first by name; else a machine whose months arrived
// before its header. None holds them: the hostname, unless a file was left unread (a machine left out, or a listed
// month not here yet), which might hold them. A machine found by its sessions is this one (reinstalled, or the ghost
// adopted): its header's id comes with it. Otherwise there is none, and the caller makes one.
export async function chooseMachine(store: Store, sessions: Iterable<string>, hostname: string): Promise<{ machine: string; id?: string }> {
    const files = await store.read('all');
    const wanted = new Set(sessions);
    wanted.delete(UNKNOWN);
    const { snaps, problems } = loadArchive(files);
    let found: Snapshot | undefined;
    for (const s of snaps) // by name
        if (s.rows.some((r) => wanted.has(r.s)) && (!found || (s.updated ?? '') > (found.updated ?? ''))) found = s;
    if (found) return found.id ? { machine: found.machine, id: found.id } : { machine: found.machine };
    const early = headerless(files, wanted);
    if (early !== undefined) return { machine: early };
    const left = problems[0];
    if (left) throw new ArchiveError(left.kind, { file: left.file });
    return { machine: hostMachine(hostname) };
}

export const newMachineId = (): string => randomUUID();

// A header without an id (converted from 2.0) passes; the caller writes its own id into it
export function checkId(stored: Snapshot | undefined, id: string): void {
    if (stored?.id && stored.id !== id) throw new ArchiveError('id', { machine: stored.machine });
}
