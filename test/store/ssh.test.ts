import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseRemote, shQuote, sshArgs } from '../../src/store/remote.ts';
import { type Runner, SshError, spawnRunner, sshStore } from '../../src/store/ssh.ts';
import { gunzip, gzip, packTar, unpackTar } from '../../src/store/tar.ts';
import { tempDir } from '../tmp.ts';

const NAME = "machines/Uğur's Mac #1 %20/2026-12.cc-cost";
const LONG = `machines/${'x'.repeat(140)}/${'y'.repeat(142)}.cc-cost`; // 300 bytes: a pax path
const REMOTE = "pi@host:cc-cost/Uğur's data";

// Every file under a folder, as sorted relative POSIX paths
const list = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .map((f) => f.split(path.sep).join('/')).sort();

// The server's side run by the local shell: `home` stands for the remote home folder, `pre` runs first
const shell = (home: string, pre = ''): Runner => (args, input) =>
    spawnRunner('sh')(['-c', `${pre}cd ${shQuote(home)} && ${args.at(-1)}`], input);

const POSIX = { skip: process.platform === 'win32' ? 'the server side needs a POSIX shell' : false };

function server() {
    const home = tempDir();
    return { home, root: path.join(home, 'cc-cost', "Uğur's data"), store: sshStore(REMOTE, shell(home)) };
}

test('ssh (shell): a missing folder reads as an empty map, then exists', POSIX, async () => {
    const { root, store } = server();
    assert.deepEqual(await store.read('all'), new Map());
    assert.deepEqual(await store.read({ own: 'me' }), new Map());
    assert.ok(fs.statSync(path.join(root, 'machines')).isDirectory());
});

test('ssh (shell): write then read round-trips odd and long names; overwrite replaces', POSIX, async () => {
    const { root, store } = server();
    const files = new Map([[NAME, 'ç ü 😀\n'], [LONG, 'long'], ['pricing.cc-cost', '{}'], ['empty.cc-cost', '']]);
    await store.write(files);
    assert.deepEqual(await store.read('all'), files);
    await store.write(new Map([['pricing.cc-cost', '{"new":1}']]));
    assert.equal((await store.read('all')).get('pricing.cc-cost'), '{"new":1}');
    assert.deepEqual(list(root), [...files.keys()].sort(), 'no staging folder is left');
});

test('ssh (shell): own selection never sends other machines\' months', POSIX, async () => {
    const { store } = server();
    const me = "Uğur's Mac #1 %20";
    await store.write(new Map([
        ['dashboard.html', 'page'], ['dashboard/app.js', 'js'], [NAME, 'mine'], [`machines/${me}/prices.cc-cost`, 'p'],
        ['machines/other.cc-cost', 'header'], ['machines/other/2026-12.cc-cost', 'theirs'],
        ['machines/other/prices.cc-cost', 'prices'],
        // 2.0's root files and headers with their copies: an own read sends them all, originals beside copies
        ['pc.json', '{}'], ['pc (2).json', '{}'], ['machines/old.json', '{}'], ['machines/old (1).json', '{}'],
    ]));
    assert.deepEqual([...(await store.read({ own: me })).keys()].sort(), [
        'dashboard.html', NAME, `machines/${me}/prices.cc-cost`, 'machines/old (1).json', 'machines/old.json', 'machines/other.cc-cost',
        'machines/other/prices.cc-cost', 'pc (2).json', 'pc.json',
    ]);
    assert.equal((await store.read('all')).size, 11);
});

test('ssh (shell): backup/ is neither sent nor read but by its own selection', POSIX, async () => {
    const { home, store } = server();
    const backup = new Map([['backup/2026-12-20/machines/me.json', 'old'], ['backup/2026-12-20/me.json', 'legacy']]);
    await store.write(new Map([...backup, ['machines/me/2026-12.cc-cost', 'mine'], ['pricing.cc-cost', '{}']]));
    // What the server sends, before the store's own filter
    const sent: string[][] = [];
    const seeing: Runner = async (args, input) => {
        const res = await shell(home)(args, input);
        sent.push(res.stdout.length ? [...unpackTar(gunzip(res.stdout)).keys()].sort() : []);
        return res;
    };
    const watched = sshStore(REMOTE, seeing);
    const data = ['machines/me/2026-12.cc-cost', 'pricing.cc-cost'];
    assert.deepEqual([...(await watched.read('all')).keys()].sort(), data);
    assert.deepEqual([...(await watched.read({ own: 'me' })).keys()].sort(), data);
    assert.deepEqual(await watched.read('backup'), backup);
    assert.deepEqual(sent, [data, data, [...backup.keys()].sort()]);
});

test('ssh (shell): no backup folder reads as an empty map', POSIX, async () => {
    const { store } = server();
    await store.write(new Map([['pricing.cc-cost', '{}']]));
    assert.deepEqual(await store.read('backup'), new Map());
});

test('ssh (shell): remove deletes, ignores missing paths and prunes empty folders', POSIX, async () => {
    const { root, store } = server();
    await store.write(new Map([['machines/me/2026-11.cc-cost', '1'], ['machines/me/2026-12.cc-cost', '2'],
        ['machines/old/x/2026-01.cc-cost', '3'], ['top.cc-cost', '4']]));
    await store.remove(['machines/me/2026-11.cc-cost', 'machines/old/x/2026-01.cc-cost', 'nope/missing.cc-cost', 'top.cc-cost']);
    assert.deepEqual(list(root), ['machines/me/2026-12.cc-cost']);
    assert.equal(fs.existsSync(path.join(root, 'machines', 'old')), false);
    await store.remove(['machines/me/2026-12.cc-cost']);
    assert.deepEqual(fs.readdirSync(root), [], 'folders pruned up to, not including, the archive folder');
});

test('ssh (shell): a staging folder older than an hour is cleaned; a fresh one is kept and never read', POSIX, async () => {
    const { root, store } = server();
    for (const name of ['.incoming-1', '.incoming-2']) {
        fs.mkdirSync(path.join(root, name, 'machines'), { recursive: true });
        fs.writeFileSync(path.join(root, name, 'machines', 'x.cc-cost'), 'staged');
    }
    const old = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(path.join(root, '.incoming-1'), old, old);
    assert.deepEqual(await store.read('all'), new Map());
    await store.write(new Map([['a.cc-cost', 'a']]));
    assert.deepEqual(fs.readdirSync(root).sort(), ['.incoming-2', 'a.cc-cost', 'machines']);
});

test('ssh (shell): a write killed between moves leaves each file old or new; the next write works', POSIX, async () => {
    const { home, root, store } = server();
    const names = ['a.cc-cost', 'machines/me/b.cc-cost', 'machines/me/c.cc-cost'];
    await store.write(new Map(names.map((n) => [n, 'old'])));
    // An mv that moves the first file, then kills the remote shell and the move loop, as a dropped connection would
    const bin = tempDir();
    fs.writeFileSync(path.join(bin, 'mv'), [
        '#!/bin/sh',
        'n=$(cat "$0.n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$0.n"',
        'if [ $n -ge 2 ]; then kill -9 $PPID; exit 1; fi',
        'exec /bin/mv "$@"',
    ].join('\n'), { mode: 0o755 });
    const killed = sshStore(REMOTE, shell(home, `PATH=${shQuote(bin)}:$PATH; export PATH; `));
    await assert.rejects(killed.write(new Map(names.map((n) => [n, 'new']))), SshError);
    const texts = names.map((n) => fs.readFileSync(path.join(root, n), 'utf8'));
    assert.deepEqual(texts.toSorted(), ['new', 'old', 'old'], texts.join());
    assert.equal(fs.readdirSync(root).filter((n) => n.startsWith('.incoming-')).length, 1, 'the killed write\'s staging is left');
    await store.write(new Map(names.map((n) => [n, 'newer'])));
    assert.deepEqual(await store.read('all'), new Map(names.map((n) => [n, 'newer'])));
});

test('ssh (shell): files are moved into place in the map\'s order', POSIX, async () => {
    const { home, root } = server();
    // An mv that logs its arguments, then moves
    const bin = tempDir();
    fs.writeFileSync(path.join(bin, 'mv'), ['#!/bin/sh', 'printf \'%s\\n\' "$*" >> "$0.log"', 'exec /bin/mv "$@"'].join('\n'), { mode: 0o755 });
    const names = ['z.cc-cost', 'machines/me/a.cc-cost', 'm.cc-cost', 'machines/index.cc-cost'];
    await sshStore(REMOTE, shell(home, `PATH=${shQuote(bin)}:$PATH; export PATH; `)).write(new Map(names.map((n) => [n, n])));
    const moves = fs.readFileSync(path.join(bin, 'mv.log'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(moves.map((m) => /^-f -- \.incoming-[0-9a-f]{16}\/(.+) \.\/(.+)$/.exec(m)?.slice(1)), names.map((n) => [n, n]), moves.join('\n'));
    assert.deepEqual(list(root), names.toSorted());
});

test('ssh (shell): names starting with "-" are never read as options', POSIX, async () => {
    const { root, store } = server();
    const files = new Map([['-x.cc-cost', 'x'], ['machines/-y/-z.cc-cost', 'z']]);
    await store.write(files);
    assert.deepEqual(await store.read('all'), files);
    assert.deepEqual(await store.read({ own: '-y' }), files);
    await store.remove([...files.keys()]);
    assert.deepEqual(fs.readdirSync(root), []);
});

test('ssh (shell): remove on a missing archive folder succeeds', POSIX, async () => {
    const { root, store } = server();
    await store.remove(['a.cc-cost', 'machines/me/2026-12.cc-cost']);
    assert.equal(fs.existsSync(root), false);
});

test('ssh (shell): remove in an archive folder that cannot be entered fails', {
    skip: process.platform === 'win32' ? 'the server side needs a POSIX shell' : process.getuid?.() === 0 ? 'root enters any folder' : false,
}, async () => {
    const { root, store } = server();
    await store.write(new Map([['a.cc-cost', 'a']]));
    fs.chmodSync(root, 0o000);
    try {
        await assert.rejects(store.remove(['a.cc-cost']), SshError);
    } finally {
        fs.chmodSync(root, 0o755);
    }
    assert.ok(fs.existsSync(path.join(root, 'a.cc-cost')));
});

// A server that answers every call with `result` and records the calls
function fake(result: Partial<Awaited<ReturnType<Runner>>> = {}) {
    const calls: { args: string[]; input?: Buffer }[] = [];
    const run: Runner = async (args, input) => {
        calls.push({ args, input });
        return { status: 0, stdout: Buffer.alloc(0), stderr: '', ...result };
    };
    return { calls, run };
}

test('ssh: an unparsable address is refused; where is the address as given', () => {
    assert.throws(() => sshStore('pi@host'), /not user@host:path or ssh:\/\/user@host:port\/path: pi@host/);
    assert.equal(sshStore(REMOTE, fake().run).where, REMOTE);
});

test('ssh: each operation is one ssh call with the never-prompt options, the command run by sh', async () => {
    const { calls, run } = fake();
    const store = sshStore('ssh://pi@[::1]:2222//srv/cc-cost', run);
    await store.read('all');
    await store.read({ own: 'me' });
    await store.write(new Map([['a.cc-cost', 'a']]));
    await store.remove(['a.cc-cost']);
    assert.equal(calls.length, 4);
    for (const { args } of calls) {
        assert.deepEqual(args.slice(0, -1), sshArgs(parseRemote('ssh://pi@[::1]:2222//srv/cc-cost')!));
        assert.match(args.at(-1)!, /^sh -c '.*\/srv\/cc-cost/);
    }
    assert.ok(calls[2]!.input!.length > 0, 'the files go as input');
    assert.equal(calls[3]!.args.at(-1)!.includes('rmdir'), false, 'a top-level file has no folder to prune');
    await store.remove(['m/x/a.cc-cost', 'm/x/b.cc-cost']);
    assert.match(calls[4]!.args.at(-1)!, /rmdir -p -- '\\''m\/x'\\'' 2>/, 'each folder once');
});

test('ssh: nothing to remove makes no call; bad paths are refused before any call', async () => {
    const { calls, run } = fake();
    const store = sshStore(REMOTE, run);
    await store.remove([]);
    await assert.rejects(store.write(new Map([['../x', 'x']])), /bad path/);
    await assert.rejects(store.remove(['/etc/passwd']), /bad path/);
    assert.equal(calls.length, 0);
});

test('ssh: each write stages in a folder named by the client at random', async () => {
    const { calls, run } = fake();
    const store = sshStore(REMOTE, run);
    await store.write(new Map([['a.cc-cost', 'a']]));
    await store.write(new Map([['a.cc-cost', 'a']]));
    const names = calls.map((c) => /\.incoming-([0-9a-f]{16})\b/.exec(c.args.at(-1)!)?.[1]);
    assert.equal(names.length, 2);
    assert.ok(names[0] && names[1] && names[0] !== names[1], names.join());
});

test('ssh: the client filters what the server sent', async () => {
    const sent = new Map([['ok.cc-cost', 'ok'], ['a/../b', 'bad'], ['.incoming-1/x.cc-cost', 'staged'],
        ['machines/me/2026-12.cc-cost', 'mine'], ['machines/other/2026-12.cc-cost', 'theirs']]);
    const store = sshStore(REMOTE, fake({ stdout: gzip(packTar(sent)) }).run);
    assert.deepEqual([...(await store.read('all')).keys()], ['ok.cc-cost', 'machines/me/2026-12.cc-cost', 'machines/other/2026-12.cc-cost']);
    assert.deepEqual([...(await store.read({ own: 'me' })).keys()], ['ok.cc-cost', 'machines/me/2026-12.cc-cost']);
});

test('ssh: output that is not a gzip tar is an unreadable archive, not a tar error', async () => {
    const store = sshStore(REMOTE, fake({ stdout: Buffer.from('Welcome to the Pi!\n') }).run);
    await assert.rejects(store.read('all'), (e: Error) => /archive from pi@host:.* could not be read/.test(e.message));
});

test('ssh: a read whose GNU tar exits 1 (a file changed as it was read) counts if its archive unpacks', async () => {
    const changed = 'tar: ./machines: file changed as we read it\n';
    const ok = sshStore(REMOTE, fake({ status: 1, stdout: gzip(packTar(new Map([['a.cc-cost', 'a']]))), stderr: changed }).run);
    assert.deepEqual(await ok.read('all'), new Map([['a.cc-cost', 'a']]));
    const garbage = sshStore(REMOTE, fake({ status: 1, stdout: Buffer.from('garbage'), stderr: changed }).run);
    await assert.rejects(garbage.read('all'), /archive from pi@host:.* could not be read/);
    const nothing = sshStore(REMOTE, fake({ status: 1, stderr: 'mkdir: cannot create directory\n' }).run);
    await assert.rejects(nothing.read('all'), (e: Error) => e instanceof SshError && e.message === 'mkdir: cannot create directory');
    // bsdtar and BusyBox exit 1 on a real error, with a whole archive: that is never silent
    const error = sshStore(REMOTE, fake({ status: 1, stdout: gzip(packTar(new Map([['a.cc-cost', 'a']]))), stderr: 'tar: ./b.cc-cost: Can\'t open: Permission denied\n' }).run);
    await assert.rejects(error.read('all'), (e: Error) => e instanceof SshError && e.message === 'tar: ./b.cc-cost: Can\'t open: Permission denied');
    const write = sshStore(REMOTE, fake({ status: 1, stdout: Buffer.from('x'), stderr: changed }).run);
    await assert.rejects(write.write(new Map([['a.cc-cost', 'a']])), SshError, 'only a read tolerates it');
});

test('ssh: failures carry ssh\'s message and kind', async () => {
    const fail = async (status: number, stderr: string) => {
        const err = await sshStore(REMOTE, fake({ status, stderr }).run).read('all').catch((e: unknown) => e);
        assert.ok(err instanceof SshError);
        return { message: err.message, kind: err.kind };
    };
    assert.deepEqual(await fail(255, 'pi@host: Permission denied (publickey).\n'), { message: 'pi@host: Permission denied (publickey).', kind: 'auth' });
    assert.deepEqual(await fail(255, 'Host key verification failed.\r\n'), { message: 'Host key verification failed.', kind: 'hostkey' });
    assert.deepEqual(await fail(255, ''), { message: 'ssh exited with 255', kind: undefined });
    assert.deepEqual(await fail(255, "Warning: Permanently added 'host' (ED25519) to the list of known hosts.\r\nConnection closed by 10.0.0.2 port 22\r\n"),
        { message: 'Connection closed by 10.0.0.2 port 22', kind: 'refused' });
    // Only ssh's own failures (status 255) have a kind: a remote command's error is not a refused login
    assert.deepEqual(await fail(2, 'tar: ./x: Permission denied\n'), { message: 'tar: ./x: Permission denied', kind: undefined });
});

test('ssh: spawnRunner pipes input, collects output and the exit status', async () => {
    const node = spawnRunner(process.execPath);
    const echo = 'process.stdin.pipe(process.stdout); process.stderr.write("ü"); process.stdin.on("end", () => { process.exitCode = 3; })';
    assert.deepEqual(await node(['-e', echo], Buffer.from('hi ü')), { status: 3, stdout: Buffer.from('hi ü'), stderr: 'ü' });
    // Exits without reading 8 MB of input: the broken pipe is not an error of its own
    assert.equal((await node(['-e', 'process.exit(5)'], Buffer.alloc(8 << 20))).status, 5);
    const slow = await spawnRunner(process.execPath, 200)(['-e', 'setTimeout(() => {}, 10_000)']);
    assert.equal(slow.status, 255);
    assert.match(slow.stderr, /timed out/);
    await assert.rejects(spawnRunner(path.join(tempDir(), 'no-such-ssh'))([]), /ENOENT/);
});
