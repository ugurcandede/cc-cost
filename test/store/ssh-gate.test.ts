import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sshTests } from '../store-ssh/gate.ts';

test('ssh gate: the real-sshd tests run with a server, skip without one, and fail without one in CI', () => {
    const server = { CC_COST_SSH_TEST: 'ssh://cc@127.0.0.1:2222/data', CC_COST_SSH_KEY: '/k' };
    assert.deepEqual(sshTests(server), { skip: false });
    assert.deepEqual(sshTests({ ...server, CI: 'true' }), { skip: false });
    assert.match(String(sshTests({}).skip), /needs CC_COST_SSH_TEST/);
    assert.match(String(sshTests({ CC_COST_SSH_TEST: server.CC_COST_SSH_TEST }).skip), /needs/);
    assert.throws(() => sshTests({ CI: 'true' }), /CC_COST_SSH_TEST or CC_COST_SSH_KEY is missing/);
    assert.throws(() => sshTests({ CI: 'true', CC_COST_SSH_KEY: '/k' }), /missing/);
});
