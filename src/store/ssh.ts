// A store in a folder on the user's own server, reached with the system's ssh: one call per operation,
// the files moving as one gzipped tar, nothing kept on this computer. The server needs a POSIX shell and tar
// (GNU, BSD or BusyBox), so the commands use only options all three accept.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { checkPath, selects, validPath } from './paths.ts';
import { parseRemote, shQuote, sshArgs, sshFailure, type SshFailure } from './remote.ts';
import type { Selection, Store } from './store.ts';
import { gunzip, gzip, packTar, unpackTar } from './tar.ts';

export interface RunResult { status: number; stdout: Buffer; stderr: string }
export type Runner = (args: string[], input?: Buffer) => Promise<RunResult>; // args are ssh's; the last is the remote command

export function spawnRunner(cmd = 'ssh', timeoutMs = 120_000): Runner {
    return (args, input) => new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { windowsHide: true });
        const out: Buffer[] = [];
        let err = '';
        child.stdout.on('data', (b: Buffer) => out.push(b));
        child.stderr.setEncoding('utf8').on('data', (s: string) => { err += s; });
        // Not spawn's own timeout option: its timer outlives a command that failed to start
        let late = false;
        const timer = setTimeout(() => { late = true; child.kill(); }, timeoutMs);
        child.on('error', reject); // 'close' follows
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ status: code ?? 255, stdout: Buffer.concat(out), stderr: late ? `${err}\nssh timed out after ${timeoutMs / 1000} s` : err });
        });
        // ssh may exit without reading its input (a refused login): the broken pipe is that exit, not an error of its own
        child.stdin.on('error', () => {});
        child.stdin.end(input);
    });
}

export class SshError extends Error {
    readonly kind: SshFailure | undefined;
    constructor(status: number, stderr: string) {
        const text = stderr.split(/\r?\n/).filter((l) => !/Permanently added/.test(l)).join('\n').trim();
        super(text || `ssh exited with ${status}`);
        // ssh exits with 255 on its own failures; any other status is the remote command's
        this.kind = status === 255 ? sshFailure(text) : undefined;
    }
}

// What a machine reads of the archive (see isOwn), listed by the server so other machines' months stay there:
// root entries but the machines, page-asset and backup folders, the machines' header files, its own folder, every prices file
function ownList(own: string): string {
    const mine = `./machines/${shQuote(own)}`;
    return 'set --; ' +
        'for f in ./*; do case $f in ./machines|./dashboard|./backup) ;; *) [ -e "$f" ] && set -- "$@" "$f";; esac; done; ' +
        'for f in ./machines/*; do [ -f "$f" ] && set -- "$@" "$f"; done; ' +
        `[ -d ${mine} ] && set -- "$@" ${mine}; ` +
        `for f in ./machines/*/prices.*; do case $f in ${mine}/*) ;; *) [ -f "$f" ] && set -- "$@" "$f";; esac; done; ` +
        '[ $# = 0 ] || COPYFILE_DISABLE=1 tar -czf - "$@"';
}

export function sshStore(remote: string, run: Runner = spawnRunner()): Store {
    const r = parseRemote(remote);
    if (!r) throw new Error(`not user@host:path or ssh://user@host:port/path: ${remote}`);
    const dir = shQuote(r.dir);

    // Each command is run by sh, whatever the login shell (zsh, the macOS default, fails on a glob matching nothing).
    // `changing` marks a read: GNU tar exits 1 with "file changed as we read it" when another machine writes during
    // the read; the archive it sent is still whole, and unpacking it checks that. bsdtar and BusyBox exit 1 on any error.
    const call = async (command: string, input?: Buffer, changing = false): Promise<Buffer> => {
        const res = await run([...sshArgs(r), `sh -c ${shQuote(command)}`], input);
        const changed = changing && res.status === 1 && res.stdout.length > 0 && /file changed as we read it/.test(res.stderr);
        if (res.status !== 0 && !changed) throw new SshError(res.status, res.stderr);
        return res.stdout;
    };

    return {
        where: remote,

        async read(selection: Selection) {
            // COPYFILE_DISABLE: a macOS server's tar would add ._* entries for files with extended attributes
            const out = await call(`mkdir -p ${dir}/machines && cd ${dir} || exit; ` + (
                selection === 'all' ? `COPYFILE_DISABLE=1 tar -czf - --exclude='./.incoming-*' --exclude='./backup' .`
                : selection === 'backup' ? 'if [ -d ./backup ]; then COPYFILE_DISABLE=1 tar -czf - ./backup; fi'
                : ownList(selection.own)), undefined, true);
            const files = new Map<string, string>();
            if (!out.length) return files; // nothing to send
            let sent: Map<string, string>;
            try {
                sent = unpackTar(gunzip(out));
            } catch (cause) {
                throw new Error(`the archive from ${remote} could not be read`, { cause });
            }
            // The server's selection saves the transfer; this filter is the rule
            for (const [p, text] of sent) if (validPath(p) && selects(selection, p)) files.set(p, text);
            return files;
        },

        // Unpacked into a staging folder named at random here (two machines never share one), then each file renamed
        // into place in the map's order: a write cut short leaves every file old or new. A staging folder over an
        // hour old was left by such a write and is removed. "./" and "--": a name starting with "-" is no option.
        async write(files: Map<string, string>) {
            for (const p of files.keys()) checkPath(p);
            await call(`mkdir -p ${dir} && cd ${dir} || exit; ` +
                `find . ! -name . -prune -name '.incoming-*' -mmin +60 -exec rm -rf {} +; ` +
                `st=.incoming-${randomBytes(8).toString('hex')}; ` +
                'put() { for f do mkdir -p -- "$(dirname "./$f")" && mv -f -- "$st/$f" "./$f" || return; done; }; ' +
                `mkdir "$st" && tar -xzf - -C "$st" && put ${[...files.keys()].map(shQuote).join(' ')}; ` +
                's=$?; rm -rf "$st"; exit $s', gzip(packTar(files)));
        },

        // Then each emptied folder up to, not including, the archive folder
        async remove(paths: string[]) {
            for (const p of paths) checkPath(p);
            if (!paths.length) return;
            const parents = new Set(paths.filter((p) => p.includes('/')).map((p) => p.slice(0, p.lastIndexOf('/'))));
            // A missing archive folder has nothing to remove; one that cannot be entered fails
            await call(`[ -d ${dir} ] || exit 0; cd ${dir} || exit 1; rm -f -- ${paths.map(shQuote).join(' ')}` +
                (parents.size ? ` && { rmdir -p -- ${[...parents].map(shQuote).join(' ')} 2>/dev/null || :; }` : ''));
        },
    };
}
