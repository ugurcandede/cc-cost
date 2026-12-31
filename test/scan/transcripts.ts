import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../tmp.ts';

// Transcript lines and fake Claude Code folders for the scan tests

export const PROJECT = path.join('projects', 'Q--Projects-app');

// A fake ~/.claude with one project directory and the given transcript files; a string is written as it is
export function claudeDir(files: Record<string, (object | string)[]>): string {
    const root = tempDir('cc-cost-');
    const proj = path.join(root, PROJECT);
    fs.mkdirSync(path.join(proj, 'sess-1', 'subagents'), { recursive: true });
    for (const [name, lines] of Object.entries(files))
        fs.writeFileSync(path.join(proj, name), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
    return root;
}

export const call = (id: string, over: Record<string, unknown> = {}, usage: Record<string, unknown> = {}) => ({
    type: 'assistant',
    requestId: 'req-' + id,
    timestamp: '2026-09-10T10:00:00.000Z',
    sessionId: 'sess-1',
    cwd: 'Q:\\Projects\\app',
    ...over,
    message: {
        id: 'msg-' + id,
        model: 'claude-opus-5',
        usage: {
            input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50,
            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 50 },
            ...usage,
        },
    },
});

export const route = (credential: string, sessionId = 'sess-1', provider = 'anthropic') => ({ type: 'api-request-route', provider, credential, sessionId });

export const owner = (accountUuid: string | undefined, sessionId = 'sess-1', organizationUuid?: string) =>
    ({ type: 'session-owner', accountUuid, organizationUuid, via: 'login', sessionId });
