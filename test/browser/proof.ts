import fs from 'node:fs';
import path from 'node:path';

export const MARKER = '.cc-cost-proof';

// The browser tests overwrite data files, so a folder given to them (CC_COST_PROOF_DIR) must plainly be a trial
// folder: never one named cc-cost (the real data folder's name), and one that holds the marker, which only a
// person creates. The real archive never has it, whatever it is mounted or linked as.
export function proofFolder(dir: string): string {
    const real = fs.realpathSync(dir);
    if (path.basename(real).toLowerCase() === 'cc-cost') throw new Error(`refusing to write into ${real}: that is the name of a real data folder`);
    if (!fs.statSync(path.join(real, MARKER), { throwIfNoEntry: false })?.isFile())
        throw new Error(`refusing to write into ${real}: it has no ${MARKER} file; if it really is a trial folder, create an empty ${MARKER} file in it by hand`);
    return real;
}
