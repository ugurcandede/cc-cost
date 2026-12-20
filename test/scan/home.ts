import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { tempDir } from '../tmp.ts';

const KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR'];

// A temporary home folder for one test, so nothing reads the real ~/.claude or ~/.claude.json.
// XDG_CONFIG_HOME points inside it; CLAUDE_CONFIG_DIR is unset. Both are restored after the test.
export function fakeHome(t: TestContext): string {
    const saved = KEYS.map((k) => [k, process.env[k]] as const);
    t.after(() => {
        for (const [k, v] of saved) v === undefined ? delete process.env[k] : (process.env[k] = v);
    });
    const home = tempDir('cc-cost-home-');
    process.env.HOME = process.env.USERPROFILE = home;
    process.env.XDG_CONFIG_HOME = path.join(home, 'xdg');
    delete process.env.CLAUDE_CONFIG_DIR;
    if (os.homedir() !== home) throw new Error('os.homedir() does not follow HOME/USERPROFILE');
    return home;
}
