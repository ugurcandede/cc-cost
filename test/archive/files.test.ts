import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OLD_PRICING, hostMachine } from '../../src/archive/files.ts';

// The rest of the archive's file rules are in src/core/files.ts (test/core/files.test.ts)

test('2.0 pricing file', () => {
    assert.equal(OLD_PRICING, 'pricing.json');
});

test('hostMachine', () => {
    assert.equal(hostMachine('10.0.0.12'), '10.0.0.12');
    assert.equal(hostMachine("Uğur's Mac"), 'U_ur_s_Mac');
    assert.equal(hostMachine(''), 'machine');
    assert.equal(hostMachine('index'), 'machine');
    assert.equal(hostMachine('Index'), 'machine');
    assert.equal(hostMachine('.local'), 'machine');
    assert.equal(hostMachine('nul'), 'machine');
});
