import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../tmp.ts';
import { MARKER, proofFolder } from './proof.ts';

// The guard that keeps the browser tests out of a real data folder; needs no browser.

const folder = (name: string, files: string[] = []) => {
    const dir = path.join(tempDir('cc-cost-guard-'), name);
    fs.mkdirSync(dir);
    for (const f of files) fs.writeFileSync(path.join(dir, f), '');
    return dir;
};

test('proofFolder refuses a folder named cc-cost in any case', () => {
    for (const name of ['cc-cost', 'CC-COST', 'Cc-Cost']) {
        const dir = folder(name, [MARKER]);
        assert.throws(() => proofFolder(dir), /name of a real data folder/);
    }
});

test('proofFolder refuses a link with another name to a folder named cc-cost', () => {
    const real = folder('cc-cost', [MARKER]);
    const link = path.join(tempDir('cc-cost-guard-'), 'trial');
    fs.symlinkSync(real, link, 'junction');
    assert.throws(() => proofFolder(link), /name of a real data folder/);
});

test('proofFolder refuses a folder without the marker, empty or not, and never marks it', () => {
    for (const files of [[], ['index.cc-cost']]) {
        const dir = folder('proof', files);
        assert.throws(() => proofFolder(dir), new RegExp(`create an empty \\${MARKER} file in it by hand`));
        assert.deepEqual(fs.readdirSync(dir), files);
    }
});

test('proofFolder refuses a folder whose marker is a directory', () => {
    const dir = folder('proof');
    fs.mkdirSync(path.join(dir, MARKER));
    assert.throws(() => proofFolder(dir), new RegExp(`create an empty \\${MARKER} file in it by hand`));
});

test('proofFolder takes a marked folder', () => {
    for (const files of [[MARKER], [MARKER, 'dashboard.html']]) {
        const dir = folder('proof', files);
        assert.equal(proofFolder(dir), fs.realpathSync(dir));
    }
});
