// A server reached with the system's ssh, written one of two ways:
//   user@host:path                       scp's own syntax, port 22
//   ssh://user@host:port/path            a URL, for another port; scp:// is the same
// The path is relative to the remote home folder; in a URL, "//" after the port starts an absolute one
// (ssh://pi@host:2222//srv/cc-cost). In the scp form only the first ":" separates host and path, so a
// second one means a port typed into the path (pi@host:2222:cc-cost): refused, see remoteProblem.
export interface Remote {
    host: string; // [user@]host, IPv6 in brackets
    port?: number;
    dir: string;
}

// A host ssh would read as an option (-oProxyCommand=… runs a command): one starting with "-", after any user
// or inside IPv6 brackets
const optionLike = (host: string) => /^\[?-|@\[?-/.test(host);

// Nor a folder with a segment a remote command would read as an option, or with a control character
export function parseRemote(remote: string): Remote | undefined {
    const r = parse(remote.trim());
    return r && !optionLike(r.host) && !/(^|\/)-|[\x00-\x1f\x7f]/.test(r.dir) ? r : undefined;
}

function parse(text: string): Remote | undefined {
    const url = /^(?:ssh|scp):\/\/((?:[^@/\s]+@)?(?:\[[^\]\s]+\]|[^:/\s]+))(?::(\d+))?(?:\/(.*))?$/.exec(text);
    if (url) {
        const port = url[2] ? Number(url[2]) : undefined;
        if (port !== undefined && (port < 1 || port > 65535)) return undefined;
        const p = url[3] ?? '';
        return { host: url[1]!, port, dir: p.startsWith('/') ? p.replace(/\/+$/, '') || '/' : home(p) };
    }
    if (/^[a-z]+:\/\//i.test(text)) return undefined; // another scheme
    const m = /^([^:\s]+):([^:]*)$/.exec(text);
    return m ? { host: m[1]!, dir: home(m[2]!) } : undefined;
}
// "~/x", "x/" and "" all mean a folder in the home folder
const home = (p: string) => p.replace(/^~\/?/, '').replace(/\/+$/, '') || '.';

// Why a remote was refused: a port typed into the scp form, or neither form at all
export function remoteProblem(remote: string): 'port' | 'form' | undefined {
    const text = remote.trim();
    if (parseRemote(text)) return undefined;
    return !/^[a-z]+:\/\//i.test(text) && /^[^:\s]+:.*:/.test(text) && !optionLike(text.slice(0, text.indexOf(':'))) ? 'port' : 'form';
}

// Quoted for the remote POSIX shell
export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// Never prompt: the schedule and the hook have no one to answer a password or host-key question.
// A new server's host key is recorded on first contact; a key that changes later is still refused.
// ssh takes the port as -p and an IPv6 host without brackets.
export function sshArgs(r: Remote): string[] {
    return [
        '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10',
        ...(r.port ? ['-p', String(r.port)] : []),
        r.host.replace(/[[\]]/g, ''),
    ];
}

// The usual ssh failures, told apart by ssh's own message, so cc-cost can say what to check
export type SshFailure = 'auth' | 'refused' | 'resolve' | 'hostkey' | 'timeout';
export function sshFailure(message: string): SshFailure | undefined {
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(message)) return 'hostkey';
    if (/Permission denied/i.test(message)) return 'auth';
    // "closed by": the port answers but nothing speaks SSH there, e.g. a proxy in front of a stopped server
    if (/Connection refused|Connection closed by|kex_exchange_identification/i.test(message)) return 'refused';
    if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(message)) return 'resolve';
    if (/timed out|ETIMEDOUT/i.test(message)) return 'timeout';
    return undefined;
}

// The user written before "@" (none means ssh's default), and the name known_hosts files the server under
export function remoteParts(remote: string): { user?: string; known: string } | undefined {
    const r = parseRemote(remote);
    if (!r) return undefined;
    const at = r.host.lastIndexOf('@');
    const name = r.host.slice(at + 1).replace(/[[\]]/g, '');
    return { user: at > 0 ? r.host.slice(0, at) : undefined, known: r.port && r.port !== 22 ? `[${name}]:${r.port}` : name };
}
