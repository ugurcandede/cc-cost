import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { dataFolderIn, syncFolders, syncthingFolders } from '../../src/setup/folders.ts';
import { tempDir } from '../tmp.ts';

const mkdir = (...parts: string[]) => {
    const dir = path.join(...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
};
const write = (file: string, text: string) => {
    mkdir(path.dirname(file));
    fs.writeFileSync(file, text);
};
const syncthingXml = (...paths: string[]) => `<configuration>${paths.map((p, i) => `<folder id="f${i}" path="${p}"></folder>`).join('')}</configuration>`;

test('Syncthing folders come from config.xml, ~ and entities resolved', () => {
    const xml = `<configuration version="37">
    <folder id="abcd-1234" label="Sync" path="~/Sync" type="sendreceive" rescanIntervalS="3600">
        <device id="DEV"></device>
    </folder>
    <folder id="efgh-5678" label="A &amp; B" path="/srv/a &amp; b &lt;&gt;&quot;&apos;" type="sendreceive"></folder>
    <folder id="home" path="~"></folder>
    <folder id="tilde" path="~other/x"></folder>
    <device id="DEV" name="pi"></device>
</configuration>`;
    assert.deepEqual(syncthingFolders(xml, '/home/me'), ['/home/me/Sync', `/srv/a & b <>"'`, '/home/me', '~other/x']);
});

test('data folder: reuses an existing cc-cost or claude-cost folder', () => {
    const root = tempDir('cc-cost-sync-');
    assert.equal(dataFolderIn(root), path.join(root, 'cc-cost'));
    fs.mkdirSync(path.join(root, 'claude-cost'));
    assert.equal(dataFolderIn(root), path.join(root, 'claude-cost'));
    fs.mkdirSync(path.join(root, 'cc-cost'));
    assert.equal(dataFolderIn(root), path.join(root, 'cc-cost'));
});

test('darwin: Syncthing, Dropbox, OneDrive, iCloud Drive and File Provider folders, existing ones only, no duplicates', () => {
    const home = tempDir('cc-cost-home-');
    const sync = mkdir(home, 'Sync');
    write(path.join(home, 'Library', 'Application Support', 'Syncthing', 'config.xml'), syncthingXml('~/Sync', '~/gone'));
    const business = mkdir(home, 'Dropbox (Work)');
    write(path.join(home, '.dropbox', 'info.json'), JSON.stringify({ personal: { path: path.join(home, 'Dropbox') }, business: { path: business }, other: null, odd: {} }));
    const dropbox = mkdir(home, 'Dropbox');
    const icloud = mkdir(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    const google = mkdir(home, 'Library', 'CloudStorage', 'GoogleDrive-me@gmail.com', 'My Drive');
    const oneDrive = mkdir(home, 'Library', 'CloudStorage', 'OneDrive-Personal');
    const fromEnv = mkdir(home, 'OneDrive - Work');
    const found = syncFolders('darwin', home, { OneDriveCommercial: fromEnv });
    assert.deepEqual(found.slice(0, 5), [
        { name: 'Syncthing', path: sync },
        { name: 'Dropbox', path: dropbox },
        { name: 'Dropbox', path: business },
        { name: 'OneDrive', path: fromEnv },
        { name: 'iCloud Drive', path: icloud },
    ]);
    // File Provider folders in the order the file system lists them
    assert.deepEqual(found.slice(5).sort((x, y) => x.name.localeCompare(y.name)), [
        { name: 'Google Drive', path: google },
        { name: 'OneDrive', path: oneDrive },
    ]);
});

test('linux: Syncthing in the state folder (1.27+) and in the config folder, XDG or not; ~/Dropbox, ~/Google Drive', () => {
    const home = tempDir('cc-cost-home-');
    const a = mkdir(home, 'a'), b = mkdir(home, 'b'), c = mkdir(home, 'c'), d = mkdir(home, 'd');
    write(path.join(home, '.local', 'state', 'syncthing', 'config.xml'), syncthingXml('~/a'));
    write(path.join(home, '.config', 'syncthing', 'config.xml'), syncthingXml('~/b'));
    const dropbox = mkdir(home, 'Dropbox'), google = mkdir(home, 'Google Drive');
    mkdir(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'); // a macOS folder: not looked for here
    mkdir(home, 'iCloudDrive'); // a Windows folder: not looked for here
    assert.deepEqual(syncFolders('linux', home, {}), [
        { name: 'Syncthing', path: a },
        { name: 'Syncthing', path: b },
        { name: 'Dropbox', path: dropbox },
        { name: 'Google Drive', path: google },
    ]);
    const xdg = mkdir(home, 'xdg'), state = mkdir(home, 'state');
    write(path.join(state, 'syncthing', 'config.xml'), syncthingXml('~/c'));
    write(path.join(xdg, 'syncthing', 'config.xml'), syncthingXml('~/d'));
    assert.deepEqual(syncFolders('linux', home, { XDG_CONFIG_HOME: xdg, XDG_STATE_HOME: state }).slice(0, 2), [
        { name: 'Syncthing', path: c },
        { name: 'Syncthing', path: d },
    ]);
});

test('win32: Syncthing and Dropbox under %LOCALAPPDATA% and %APPDATA%, OneDrive from the environment, iCloudDrive', () => {
    const home = tempDir('cc-cost-home-');
    const local = mkdir(home, 'AppData', 'Local'), roaming = mkdir(home, 'AppData', 'Roaming');
    const sync = mkdir(home, 'Sync');
    write(path.join(local, 'Syncthing', 'config.xml'), syncthingXml(sync));
    const team = mkdir(home, 'Team Dropbox');
    write(path.join(local, 'Dropbox', 'info.json'), JSON.stringify({ business: { path: team } }));
    const personal = mkdir(home, 'Personal Dropbox');
    write(path.join(roaming, 'Dropbox', 'info.json'), JSON.stringify({ personal: { path: personal } }));
    write(path.join(home, '.dropbox', 'info.json'), 'not json');
    const oneDrive = mkdir(home, 'OneDrive'), icloud = mkdir(home, 'iCloudDrive');
    const found = syncFolders('win32', home, { LOCALAPPDATA: local, APPDATA: roaming, OneDrive: oneDrive, OneDriveConsumer: oneDrive });
    // G:\My Drive is a drive letter of the system running the test: only the fake home's folders are compared
    assert.deepEqual(found.filter((f) => f.path.startsWith(home)), [
        { name: 'Syncthing', path: sync },
        { name: 'Dropbox', path: team },
        { name: 'Dropbox', path: personal },
        { name: 'OneDrive', path: oneDrive },
        { name: 'iCloud Drive', path: icloud },
    ]);
});

test('nothing installed: no folders', () => {
    assert.deepEqual(syncFolders('darwin', tempDir('cc-cost-home-'), {}), []);
});
