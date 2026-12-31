// Whether the real-sshd tests run: without a server they are skipped, except in CI, where that is a failure.
export function sshTests(env: Record<string, string | undefined>): { skip: string | false } {
    if (env.CC_COST_SSH_TEST && env.CC_COST_SSH_KEY) return { skip: false };
    if (env.CI) throw new Error('CI runs the real-sshd tests, but CC_COST_SSH_TEST or CC_COST_SSH_KEY is missing');
    return { skip: 'needs CC_COST_SSH_TEST and CC_COST_SSH_KEY (scripts/sshd/run.sh)' };
}
