// A store in a folder on this machine, synced (Dropbox, iCloud …) or local.
import fs from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkPath, selects, validPath } from './paths.ts';
import type { Selection, Store } from './store.ts';

export function folderStore(root: string): Store {
    return {
        where: root,

        async read(selection: Selection) {
            const files = new Map<string, string>();
            if (!fs.existsSync(root)) return files;
            for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
                if (!e.isFile()) continue;
                const p = path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/');
                // Not a store path, as half-written files (.tmp) and staging folders (.incoming-*) another writer may be filling
                if (!validPath(p)) continue;
                if (!selects(selection, p)) continue;
                files.set(p, await readFile(path.join(root, p), 'utf8'));
            }
            return files;
        },

        async write(files: Map<string, string>) {
            for (const p of files.keys()) checkPath(p);
            for (const [p, text] of files) {
                const file = path.join(root, p);
                const data = Buffer.from(text, 'utf8');
                // An unchanged file is left alone, so a synced folder has nothing to upload
                if ((await readFile(file).catch(() => null))?.equals(data)) continue;
                await mkdir(path.dirname(file), { recursive: true });
                await writeFile(file + '.tmp', data);
                await rename(file + '.tmp', file);
            }
        },

        async remove(paths: string[]) {
            for (const p of paths) checkPath(p);
            for (const p of paths) {
                await rm(path.join(root, p), { force: true });
                // Prune folders left empty, stopping at the first that is not (or is missing), never the root
                for (let d = path.posix.dirname(p); d !== '.'; d = path.posix.dirname(d)) {
                    if (!await rmdir(path.join(root, d)).then(() => true, () => false)) break;
                }
            }
        },
    };
}
