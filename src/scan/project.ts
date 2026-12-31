import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The git repository a working directory belongs to, so a session that cd's into src/foo still
// counts for its repo. Missing directories (deleted since) resolve through their nearest existing
// parent; worktrees resolve to their main repository. Falls back to the directory itself.
export function projectRoot(cwd: string): string {
    // Walking up a relative path (or a Windows path read on macOS/Linux) would search wherever cc-cost runs from
    if (!path.isAbsolute(cwd)) return cwd;
    const home = os.homedir();
    // up to the root, whose parent is itself
    for (let dir = cwd, last = ''; dir !== last; last = dir, dir = path.dirname(dir)) {
        // a dotfiles repo in $HOME must not claim every project under it
        if (dir !== home || dir === cwd) {
            const git = path.join(dir, '.git');
            try {
                if (fs.statSync(git).isDirectory()) return dir;
                const gitdir = fs.readFileSync(git, 'utf8').match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
                if (!gitdir) return dir;
                const [main, worktree] = path.resolve(dir, gitdir).split(/[\\/]\.git[\\/]worktrees[\\/]/);
                return worktree ? main! : dir;
            } catch {
                // no .git here, or the directory no longer exists
            }
        }
    }
    return cwd;
}

// A name kept from the archive when anonymizing: "p-" for a project, "b-" for a branch
export const anonymous = (prefix: 'p' | 'b', name: string) => prefix + '-' + createHash('sha256').update(name).digest('hex').slice(0, 8);
