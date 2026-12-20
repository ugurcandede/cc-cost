import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Where Claude Code keeps its data and how long it keeps transcripts. The home and XDG folders are read
// on each call, never at load.

// Comma-separated folders, with a leading ~ meaning the home folder
export const parseDirs = (list: string, home = os.homedir()) =>
    list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => path.resolve(s.replace(/^~(?=$|[\\/])/, home)));

// Claude Code data roots. The configured list wins over CLAUDE_CONFIG_DIR: a hook started from one
// account's session inherits that account's CLAUDE_CONFIG_DIR and would otherwise sync only that account.
// The CLI passes its own environment and home folder; the process's are the default.
export function claudeDirs(configured?: string[], env: Record<string, string | undefined> = process.env, home = os.homedir()): string[] {
    const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
    const dirs = configured?.length ? configured : env.CLAUDE_CONFIG_DIR ? parseDirs(env.CLAUDE_CONFIG_DIR, home) : [path.join(home, '.claude'), path.join(xdg, 'claude')];
    return dirs.filter((d) => fs.existsSync(path.join(d, 'projects')));
}

// Claude Code deletes transcripts older than cleanupPeriodDays (default 30). With several roots,
// the shortest window wins: a day older than that may have been partially cleaned up somewhere.
export function retentionDays(dirs: string[]): number {
    let min = Infinity;
    for (const dir of dirs) {
        let days = 30;
        try {
            const v = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).cleanupPeriodDays;
            if (typeof v === 'number' && v > 0) days = v;
        } catch {
            // missing or unreadable settings: Claude Code falls back to its default too
        }
        min = Math.min(min, days);
    }
    return min === Infinity ? 30 : min;
}
