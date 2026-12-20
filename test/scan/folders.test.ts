import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../tmp.ts';
import { fakeHome } from './home.ts';
import { claudeDirs, parseDirs, retentionDays } from '../../src/scan/folders.ts';

// A Claude Code folder: only folders with a projects/ subfolder count
function claudeDir(dir = tempDir('cc-cost-claude-'), settings?: string): string {
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    if (settings !== undefined) fs.writeFileSync(path.join(dir, 'settings.json'), settings);
    return dir;
}

test('parseDirs: comma-separated, trimmed, ~ is the home folder', (t) => {
    const home = fakeHome(t);
    assert.deepEqual(parseDirs(' ~/.claude , ,~/.claude-work'), [path.join(home, '.claude'), path.join(home, '.claude-work')]);
    assert.deepEqual(parseDirs('~'), [home]);
    assert.deepEqual(parseDirs('~x'), [path.resolve('~x')], 'only ~ alone or before a separator');
    assert.deepEqual(parseDirs(''), []);
});

test('claudeDirs: the configured list wins over CLAUDE_CONFIG_DIR', (t) => {
    fakeHome(t);
    const [a, b, c] = [claudeDir(), claudeDir(), claudeDir()];
    // A hook from the second account's session inherits its CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = c;
    assert.deepEqual(claudeDirs([a, b]), [a, b]);
    assert.deepEqual(claudeDirs([]), [c]);
    assert.deepEqual(claudeDirs(), [c]);
    assert.deepEqual(claudeDirs([a, path.join(a, 'missing')]), [a], 'folders without projects/ are skipped');
});

test('claudeDirs: without either, ~/.claude and the XDG claude folder, read at call time', (t) => {
    const home = fakeHome(t);
    assert.deepEqual(claudeDirs(), [], 'neither has projects/');
    const dot = claudeDir(path.join(home, '.claude'));
    const xdg = claudeDir(path.join(home, 'xdg', 'claude'));
    assert.deepEqual(claudeDirs(), [dot, xdg]);
    delete process.env.XDG_CONFIG_HOME;
    const config = claudeDir(path.join(home, '.config', 'claude'));
    assert.deepEqual(claudeDirs(), [dot, config], 'XDG_CONFIG_HOME unset: ~/.config');
});

test('claudeDirs and parseDirs: an environment and home folder passed in, not the process\'s', (t) => {
    fakeHome(t);
    process.env.CLAUDE_CONFIG_DIR = claudeDir();
    const home = tempDir('cc-cost-home-');
    const dot = claudeDir(path.join(home, '.claude'));
    const xdg = claudeDir(path.join(home, 'x', 'claude'));
    assert.deepEqual(parseDirs('~/a', home), [path.join(home, 'a')]);
    assert.deepEqual(claudeDirs(undefined, {}, home), [dot]);
    assert.deepEqual(claudeDirs(undefined, { XDG_CONFIG_HOME: path.join(home, 'x') }, home), [dot, xdg]);
    assert.deepEqual(claudeDirs(undefined, { CLAUDE_CONFIG_DIR: '~/x/claude' }, home), [xdg], '~ is the home passed in');
});

test('retentionDays: the shortest cleanupPeriodDays across folders', () => {
    const week = claudeDir(undefined, JSON.stringify({ cleanupPeriodDays: 7 }));
    const quarter = claudeDir(undefined, JSON.stringify({ cleanupPeriodDays: 90 }));
    const fortyFive = claudeDir(undefined, JSON.stringify({ cleanupPeriodDays: 45 }));
    assert.equal(retentionDays([quarter, week]), 7);
    assert.equal(retentionDays([quarter, fortyFive]), 45);
    assert.equal(retentionDays([quarter]), 90);
    // a folder without settings counts as Claude Code's default, 30
    assert.equal(retentionDays([quarter, claudeDir()]), 30);
});

test('retentionDays: 30 for missing, unreadable or meaningless settings, and for no folders', () => {
    assert.equal(retentionDays([]), 30);
    assert.equal(retentionDays([claudeDir()]), 30, 'no settings.json');
    assert.equal(retentionDays([claudeDir(undefined, '{"cleanupPeriodDays": 7')]), 30, 'cut off');
    for (const v of ['"7"', '0', '-5', 'null'])
        assert.equal(retentionDays([claudeDir(undefined, `{"cleanupPeriodDays": ${v}}`)]), 30, v);
    assert.equal(retentionDays([claudeDir(undefined, '{}')]), 30, 'not set');
});
