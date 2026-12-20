// Sync-service folders on this machine, for setup to offer as the data folder.
import fs from 'node:fs';
import path from 'node:path';
import type { Env } from '../cli/config.ts';

function exists(p: string) {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

// Folder paths in a Syncthing config.xml, ~ meaning the home folder
export function syncthingFolders(xml: string, home: string): string[] {
    const unescape = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!);
    return [...xml.matchAll(/<folder\b[^>]*?\spath="([^"]*)"/g)].map((m) => unescape(m[1]!).replace(/^~(?=$|[\\/])/, home));
}

// Sync-service folders on this machine, most likely first, with the service's name
export interface SyncFolder {
    name: string;
    path: string;
}
export function syncFolders(platform: NodeJS.Platform, home: string, env: Env): SyncFolder[] {
    const found: SyncFolder[] = [];
    const add = (name: string, ...paths: string[]) => found.push(...paths.map((p) => ({ name, path: p })));
    // Syncthing first: unlike iCloud Drive or OneDrive it is never there by default, so it was set up on purpose.
    // config.xml moved from the config to the state folder on Linux in Syncthing 1.27.
    const syncthingConfigs = [
        path.join(env.LOCALAPPDATA ?? '', 'Syncthing', 'config.xml'),
        path.join(home, 'Library', 'Application Support', 'Syncthing', 'config.xml'),
        path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'syncthing', 'config.xml'),
        path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'syncthing', 'config.xml'),
    ];
    for (const f of syncthingConfigs) {
        try {
            add('Syncthing', ...syncthingFolders(fs.readFileSync(f, 'utf8'), home));
        } catch {
            // no Syncthing, or not at this location
        }
    }
    // Dropbox records its folders (personal and business) in info.json
    const dropboxInfo = [
        path.join(env.LOCALAPPDATA ?? '', 'Dropbox', 'info.json'),
        path.join(env.APPDATA ?? '', 'Dropbox', 'info.json'),
        path.join(home, '.dropbox', 'info.json'),
    ];
    for (const f of dropboxInfo) {
        try {
            for (const v of Object.values(JSON.parse(fs.readFileSync(f, 'utf8'))) as { path?: string }[]) if (v?.path) add('Dropbox', v.path);
        } catch {
            // no Dropbox, or not at this location
        }
    }
    add('Dropbox', path.join(home, 'Dropbox'));
    add('OneDrive', ...[env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter((v): v is string => !!v));
    add('OneDrive', path.join(home, 'OneDrive'));
    if (platform === 'darwin') {
        add('iCloud Drive', path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
        try {
            for (const e of fs.readdirSync(path.join(home, 'Library', 'CloudStorage'))) {
                // File Provider folders are named <Service>-<account>, e.g. GoogleDrive-me@gmail.com
                const service = e.split('-')[0]!;
                add(service === 'GoogleDrive' ? 'Google Drive' : service, path.join(home, 'Library', 'CloudStorage', e, service === 'GoogleDrive' ? 'My Drive' : ''));
            }
        } catch {
            // no File Provider mounts
        }
    }
    if (platform === 'win32') {
        add('iCloud Drive', path.join(home, 'iCloudDrive'));
        add('Google Drive', 'G:\\My Drive');
    }
    add('Google Drive', path.join(home, 'Google Drive'));
    const seen = new Set<string>();
    return found
        .map((f) => ({ ...f, path: path.resolve(f.path) }))
        .filter((f) => !seen.has(f.path) && seen.add(f.path) && exists(f.path));
}

// Where to keep the data inside a sync folder: reuse an existing cc-cost folder (including one
// made by the original script, "claude-cost"), otherwise a new "cc-cost" folder.
export function dataFolderIn(root: string): string {
    for (const name of ['cc-cost', 'claude-cost']) if (exists(path.join(root, name))) return path.join(root, name);
    return path.join(root, 'cc-cost');
}
