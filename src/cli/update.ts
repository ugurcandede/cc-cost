// The newest published version, and how this copy was installed, for the update notice and `update`.
import fs from 'node:fs';
import path from 'node:path';

const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface UpdateCache {
    checked: string; // ISO
    latest: string;
}

export const updateCache = (configDir: string) => path.join(configDir, 'update-check.json');

// x.y.z comparison; a pre-release (x.y.z-beta) never counts as newer than its release
export function isNewer(candidate: string, current: string): boolean {
    const parse = (v: string) => {
        const [core, pre] = v.split('-');
        return { n: core!.split('.').map((x) => Number(x) || 0), pre: !!pre };
    };
    const a = parse(candidate), b = parse(current);
    for (let i = 0; i < 3; i++) if ((a.n[i] ?? 0) !== (b.n[i] ?? 0)) return (a.n[i] ?? 0) > (b.n[i] ?? 0);
    return !a.pre && b.pre;
}

// The body of a 200 from the registry; asked with a short timeout, as it runs before a report's footer
export async function fetchRegistry(url: string, timeoutMs = 3000): Promise<string> {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
}

export interface LatestOptions {
    fetch?: (url: string) => Promise<string>; // the body of a 200, or a rejection; fetchRegistry by default
    now: Date;
    offline?: boolean;
    force?: boolean;
}

// Latest published version, asked of the registry at most once a day unless `force`.
export async function latestVersion(name: string, cacheFile: string, opts: LatestOptions): Promise<string | undefined> {
    let cached: UpdateCache | undefined;
    try {
        cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch {
        // first check
    }
    const fresh = cached && opts.now.getTime() - Date.parse(cached.checked) < MAX_AGE_MS;
    if (opts.offline || (fresh && !opts.force)) return cached?.latest;
    try {
        const { fetch = fetchRegistry } = opts;
        const latest = String((JSON.parse(await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`)) as { version?: string }).version ?? '');
        if (!latest) throw new Error('no version');
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify({ checked: opts.now.toISOString(), latest } satisfies UpdateCache));
        return latest;
    } catch {
        if (opts.force) throw new Error('registry unreachable');
        return cached?.latest; // offline or registry down: say nothing new
    }
}

export type InstallMethod = 'npm' | 'yarn' | 'pnpm' | 'ephemeral' | 'unknown';

// How this copy was installed, read from where its script lives. npx, yarn dlx and pnpm dlx run from
// temporary or cache folders that get cleaned, so a schedule or hook pointing there would break silently.
export function installMethod(script: string): InstallMethod {
    if (/[\\/](_npx|dlx(-\d+)?)[\\/]/.test(script)) return 'ephemeral';
    if (!/[\\/]node_modules[\\/]@ugurcandede[\\/]cc-cost[\\/]/.test(script)) return 'unknown'; // e.g. a git checkout
    if (/[\\/]pnpm[\\/]/i.test(script)) return 'pnpm';
    if (/[\\/]yarn[\\/](data[\\/])?global[\\/]/i.test(script)) return 'yarn';
    return 'npm';
}

export const updateCommand: Record<'npm' | 'yarn' | 'pnpm', (pkg: string) => string[]> = {
    // right after a release npm's cached metadata can still lack the new version (ETARGET)
    npm: (pkg) => ['npm', 'i', '-g', `${pkg}@latest`, '--prefer-online'],
    yarn: (pkg) => ['yarn', 'global', 'add', `${pkg}@latest`],
    pnpm: (pkg) => ['pnpm', 'add', '-g', `${pkg}@latest`],
};
