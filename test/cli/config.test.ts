import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CONFIG_KEYS, ConfigError, configDir, configFile, homeDir, loadConfig, saveConfig } from '../../src/cli/config.ts';
import { tempDir } from '../tmp.ts';

test('homeDir: HOME, or USERPROFILE on Windows, else the system account\'s', () => {
    assert.equal(homeDir({ HOME: '/h', USERPROFILE: 'C:\\u' }, 'linux'), '/h');
    assert.equal(homeDir({ HOME: '/h', USERPROFILE: 'C:\\u' }, 'win32'), 'C:\\u');
    assert.equal(homeDir({}, 'darwin'), os.homedir());
    assert.equal(homeDir({ HOME: '' }, 'linux'), os.homedir(), 'empty counts as unset');
});

test('configDir: XDG_CONFIG_HOME or ~/.config on macOS and Linux, APPDATA on Windows, as 2.0', () => {
    for (const platform of ['darwin', 'linux'] as const) {
        assert.equal(configDir({ HOME: '/h', XDG_CONFIG_HOME: '/x', APPDATA: '/a' }, platform), path.join('/x', 'cc-cost'));
        assert.equal(configDir({ HOME: '/h', APPDATA: '/a' }, platform), path.join('/h', '.config', 'cc-cost'));
    }
    assert.equal(configDir({ USERPROFILE: '/u', XDG_CONFIG_HOME: '/x', APPDATA: '/a' }, 'win32'), path.join('/a', 'cc-cost'));
    assert.equal(configDir({ USERPROFILE: '/u', XDG_CONFIG_HOME: '/x' }, 'win32'), path.join('/u', 'AppData', 'Roaming', 'cc-cost'));
    assert.equal(configFile({ HOME: '/h' }, 'linux'), path.join('/h', '.config', 'cc-cost', 'config.json'));
});

test('CONFIG_KEYS: the keys config set takes, as 2.0, then report --keep\'s and analytics; machineId, setup and renaming are not among them', () => {
    assert.deepEqual([...CONFIG_KEYS], ['syncDir', 'machine', 'lang', 'timezone', 'plan', 'anonymizeProjects', 'claudeDirs', 'remote', 'reportPort', 'reportToken', 'analytics']);
});

test('saveConfig: readable by its owner only, also over a file that was not', { skip: process.platform === 'win32' ? 'no POSIX modes' : false }, () => {
    const file = path.join(tempDir(), 'config.json');
    fs.writeFileSync(file, '{}', { mode: 0o644 });
    fs.writeFileSync(file + '.tmp', 'left by a run cut off', { mode: 0o644 });
    saveConfig(file, { lang: 'en' });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(file + '.tmp'), false);
});

test('loadConfig: a missing file is an empty config that did not exist', () => {
    assert.deepEqual(loadConfig(path.join(tempDir(), 'config.json')), { config: {}, existed: false });
});

test('loadConfig: a 2.0 file as it is, with the new keys when present', () => {
    const file = path.join(tempDir(), 'config.json');
    const config = { syncDir: '/s', machine: 'mac', remote: 'pi@h:d', machineId: 'abc', setup: true, renaming: { from: 'a', to: 'b' } };
    fs.writeFileSync(file, JSON.stringify(config));
    assert.deepEqual(loadConfig(file), { config, existed: true });
});

test('loadConfig: a file that does not parse, or is not an object, is a ConfigError naming it', () => {
    const file = path.join(tempDir(), 'config.json');
    for (const text of ['{"machine": "mac"', 'null', '[]', '"x"', '']) {
        fs.writeFileSync(file, text);
        assert.throws(() => loadConfig(file), (e) => e instanceof ConfigError && e.file === file, JSON.stringify(text));
    }
    fs.writeFileSync(file, '{');
    assert.throws(() => loadConfig(file), (e: ConfigError) => e.cause instanceof SyntaxError && e.message.includes(file));
});

test('loadConfig: a file that cannot be read is no ConfigError', () => {
    const dir = tempDir(); // a folder where the file should be
    assert.throws(() => loadConfig(dir), (e) => !(e instanceof ConfigError) && (e as NodeJS.ErrnoException).code !== undefined);
});

test('saveConfig: creates the folder, writes indented JSON, replaces the file without a leftover', () => {
    const dir = path.join(tempDir(), 'a', 'cc-cost');
    const file = path.join(dir, 'config.json');
    saveConfig(file, { machine: 'mac', setup: true });
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "machine": "mac",\n  "setup": true\n}\n');
    saveConfig(file, { machine: 'pc' });
    assert.deepEqual(loadConfig(file), { config: { machine: 'pc' }, existed: true });
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
});
