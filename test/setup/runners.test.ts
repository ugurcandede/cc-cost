import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { installHook } from '../../src/setup/hook.ts';
import { installed } from '../../src/setup/runners.ts';
import { tempDir } from '../tmp.ts';
import { fakeSystem } from './fake-system.ts';

test('installed: no schedule, no PowerShell run to read one; a Windows path is this installation in any case and by either slash', () => {
    const { sys, calls } = fakeSystem('win32');
    const claude = tempDir('cc-cost-claude-');
    const self = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\Me\\cc-cost\\dist\\cli.js' };
    installHook({ node: self.node, script: 'c:/users/me/cc-cost/dist/cli.js' }, path.join(claude, 'settings.json'));
    const [schedule, hook] = installed(sys, [claude], self);
    assert.deepEqual([schedule!.installed, schedule!.runner, hook!.self], [false, undefined, true]);
    assert.deepEqual(calls.map(([cmd]) => cmd), ['schtasks'], 'only the query whether there is a task');
    // a POSIX path keeps its case
    const other = installed(sys, [claude], { ...self, script: 'C:\\Users\\Me\\cc-cost\\dist\\CLI.js' });
    assert.equal(other[1]!.self, true, 'Windows paths ignore case');
    const posix = tempDir('cc-cost-claude-');
    installHook({ node: '/usr/bin/node', script: '/Users/Me/cc-cost/dist/cli.js' }, path.join(posix, 'settings.json'));
    assert.equal(installed(sys, [posix], { node: '/usr/bin/node', script: '/users/me/cc-cost/dist/cli.js' })[1]!.self, false);
});
