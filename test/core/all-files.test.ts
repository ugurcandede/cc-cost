import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Coverage only reports files some test loaded; importing every gated file makes an untested one fail the gate.
// bin.ts and the page's entry.ts are process and page entries, outside the gate (see their headers); test/isolate.test.ts
// imports bin.ts.
const ENTRIES = [path.join('cli', 'bin.ts'), path.join('dashboard', 'entry.ts')];
for (const name of ['core', 'store', 'archive', 'scan', 'cli', 'reports', 'setup', 'i18n', 'dashboard']) {
    test(`every ${name} file is loaded`, async () => {
        const dir = path.join(import.meta.dirname, '..', '..', 'src', name);
        const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
            .filter((f) => f.endsWith('.ts') && !ENTRIES.includes(path.join(name, f)))
            .map((f) => path.join(dir, f));
        assert.notEqual(files.length, 0);
        for (const file of files) await import(pathToFileURL(file).href);
    });
}
