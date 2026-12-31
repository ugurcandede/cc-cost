import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPath, isBackup, isOwn, selects } from '../../src/store/paths.ts';

test('a relative POSIX path is accepted as it is', () => {
    for (const p of ['pricing.cc-cost', 'machines/a b/2026-12.cc-cost', "machines/Uğur's Mac #1 %20.cc-cost", '-x.cc-cost', 'a.tmp.cc-cost', 'a.incoming-1']) {
        assert.equal(checkPath(p), p);
    }
});

test('an empty, absolute, escaping or non-POSIX path is refused', () => {
    for (const p of ['', '/x', '../x', 'a/../b', 'a\\b', './a', 'a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u007fb', 'C:/x']) {
        assert.throws(() => checkPath(p), /^Error: bad path: /, JSON.stringify(p));
    }
});

test('names the stores reserve are refused: a segment ending in .tmp or starting with .incoming-', () => {
    for (const p of ['a.cc-cost.tmp', 'machines/x.tmp/a.cc-cost', '.incoming-1', '.incoming-ab/a.cc-cost', 'machines/.incoming-1/a.cc-cost']) {
        assert.throws(() => checkPath(p), /^Error: bad path: /, p);
    }
});

test('own files: root files, headers, the index, every prices file and this machine\'s folder', () => {
    for (const p of [
        'pricing.json', 'dashboard.html', 'machines/index.cc-cost', 'machines/other.cc-cost',
        'machines/other/prices.cc-cost', 'machines/me/2026-12.cc-cost', 'machines/me.json',
    ]) assert.equal(isOwn(p, 'me'), true, p);
});

test('not own: another machine\'s months and the page\'s assets', () => {
    for (const p of ['machines/other/2026-12.cc-cost', 'machines/other/2026-12.json', 'dashboard/app.js']) {
        assert.equal(isOwn(p, 'me'), false, p);
    }
});

test('backups: the backup folder, in no selection but its own', () => {
    for (const p of ['backup/2026-12-20/machines/pc.json', 'backup/2026-12-20-2/pc.json', 'backup']) {
        assert.equal(isBackup(p), true, p);
        assert.equal(selects('all', p), false, p);
        assert.equal(selects({ own: 'me' }, p), false, p);
        assert.equal(selects('backup', p), true, p);
    }
    for (const p of ['backups/x', 'machines/backup/x', 'machines/backup.cc-cost', 'backup.json', 'pricing.cc-cost']) {
        assert.equal(isBackup(p), false, p);
        assert.equal(selects('backup', p), false, p);
    }
    assert.equal(selects('all', 'machines/other/2026-12.cc-cost'), true);
    assert.equal(selects({ own: 'me' }, 'machines/other/2026-12.cc-cost'), false);
    assert.equal(selects({ own: 'me' }, 'machines/me/2026-12.cc-cost'), true);
});
