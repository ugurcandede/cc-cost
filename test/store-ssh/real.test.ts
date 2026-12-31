// The SSH store against a real sshd: test/store/ssh.test.ts's shell scenarios end to end, plus ssh's own failures.
// Runs only with CC_COST_SSH_TEST, the address of a folder to test under (ssh://user@host:port/path), and
// CC_COST_SSH_KEY, a private key that server accepts: scripts/sshd/run.sh sets both; in CI their absence fails.
// Not part of `yarn test`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { parseRemote, shQuote, sshArgs } from '../../src/store/remote.ts';
import { type Runner, SshError, spawnRunner, sshStore } from '../../src/store/ssh.ts';
import { gunzip, unpackTar } from '../../src/store/tar.ts';
import { tempDir } from '../tmp.ts';
import { sshTests } from './gate.ts';

const BASE = process.env.CC_COST_SSH_TEST;
const KEY = process.env.CC_COST_SSH_KEY;
const SSH = sshTests(process.env);

const NAME = "machines/Uğur's Mac #1 %20/2026-12.cc-cost";
const LONG = `machines/${'x'.repeat(140)}/${'y'.repeat(142)}.cc-cost`; // 300 bytes: a pax path
const RUN = randomUUID().slice(0, 8);
const known = path.join(tempDir(), 'known_hosts');

// The system's ssh with this key and a host-key file of the test's own, before the store's options: no user
// config, no agent keys (enough wrong ones end in "Too many authentication failures", not a refused key).
// `pre` runs on the server before the store's command.
const runner = (key = KEY!, pre = ''): Runner => (args, input) => spawnRunner('ssh')([
    '-F', 'none', '-i', key, '-o', 'IdentitiesOnly=yes', '-o', `UserKnownHostsFile=${known}`,
    ...args.slice(0, -1), pre + args.at(-1),
], input);

// A fresh folder with an odd name per test, the store on it, and commands run in it (or in the home folder)
let n = 0;
function server() {
    const address = `${BASE!.replace(/\/+$/, '')}/${RUN} ${++n} Uğur's #1 %20`;
    const r = parseRemote(address)!;
    const remote = async (command: string, input?: Buffer) => {
        const res = await runner()([...sshArgs(r), `sh -c ${shQuote(command)}`], input);
        assert.equal(res.status, 0, res.stderr);
        return res.stdout.toString();
    };
    const inside = (command: string, input?: Buffer) => remote(`cd ${shQuote(r.dir)} && ${command}`, input);
    // Every file in the folder, as sorted relative paths
    const list = async () => (await inside('find . -type f')).split('\n').filter(Boolean).map((f) => f.slice(2)).sort();
    return { address, r, remote, inside, list, store: sshStore(address, runner()) };
}

test('ssh (real): a missing folder reads as an empty map, then exists', SSH, async () => {
    const { inside, store } = server();
    assert.deepEqual(await store.read('all'), new Map());
    assert.deepEqual(await store.read({ own: 'me' }), new Map());
    await inside('[ -d machines ]');
});

test('ssh (real): write then read round-trips odd and long names; overwrite replaces', SSH, async () => {
    const { list, store } = server();
    const files = new Map([[NAME, 'ç ü 😀\n'], [LONG, 'long'], ['pricing.cc-cost', '{}'], ['empty.cc-cost', '']]);
    await store.write(files);
    assert.deepEqual(await store.read('all'), files);
    await store.write(new Map([['pricing.cc-cost', '{"new":1}']]));
    assert.equal((await store.read('all')).get('pricing.cc-cost'), '{"new":1}');
    assert.deepEqual(await list(), [...files.keys()].sort(), 'no staging folder is left');
});

test('ssh (real): own selection never sends other machines\' months', SSH, async () => {
    const { store } = server();
    const me = "Uğur's Mac #1 %20";
    await store.write(new Map([
        ['dashboard.html', 'page'], ['dashboard/app.js', 'js'], [NAME, 'mine'], [`machines/${me}/prices.cc-cost`, 'p'],
        ['machines/other.cc-cost', 'header'], ['machines/other/2026-12.cc-cost', 'theirs'],
        ['machines/other/prices.cc-cost', 'prices'],
    ]));
    assert.deepEqual([...(await store.read({ own: me })).keys()].sort(), [
        'dashboard.html', NAME, `machines/${me}/prices.cc-cost`, 'machines/other.cc-cost', 'machines/other/prices.cc-cost',
    ]);
    assert.equal((await store.read('all')).size, 7);
});

test('ssh (real): backup/ is neither sent nor read but by its own selection', SSH, async () => {
    const { address, store } = server();
    const backup = new Map([['backup/2026-12-20/machines/me.json', 'old'], ['backup/2026-12-20/me.json', 'legacy']]);
    await store.write(new Map([...backup, ['machines/me/2026-12.cc-cost', 'mine'], ['pricing.cc-cost', '{}']]));
    // What the server sends, before the store's own filter
    const sent: string[][] = [];
    const seeing: Runner = async (args, input) => {
        const res = await runner()(args, input);
        sent.push(res.stdout.length ? [...unpackTar(gunzip(res.stdout)).keys()].sort() : []);
        return res;
    };
    const watched = sshStore(address, seeing);
    const data = ['machines/me/2026-12.cc-cost', 'pricing.cc-cost'];
    assert.deepEqual([...(await watched.read('all')).keys()].sort(), data);
    assert.deepEqual([...(await watched.read({ own: 'me' })).keys()].sort(), data);
    assert.deepEqual(await watched.read('backup'), backup);
    assert.deepEqual(sent, [data, data, [...backup.keys()].sort()]);
    assert.deepEqual(await server().store.read('backup'), new Map());
});

test('ssh (real): remove deletes, ignores missing paths and prunes empty folders', SSH, async () => {
    const { inside, list, store } = server();
    await store.write(new Map([['machines/me/2026-11.cc-cost', '1'], ['machines/me/2026-12.cc-cost', '2'],
        ['machines/old/x/2026-01.cc-cost', '3'], ['top.cc-cost', '4']]));
    await store.remove(['machines/me/2026-11.cc-cost', 'machines/old/x/2026-01.cc-cost', 'nope/missing.cc-cost', 'top.cc-cost']);
    assert.deepEqual(await list(), ['machines/me/2026-12.cc-cost']);
    await inside('[ ! -e machines/old ]');
    await store.remove(['machines/me/2026-12.cc-cost']);
    assert.equal(await inside('ls -A'), '', 'folders pruned up to, not including, the archive folder');
});

test('ssh (real): a staging folder older than an hour is cleaned; a fresh one is kept and never read', SSH, async () => {
    const { inside, store } = server();
    await store.read('all'); // creates the folder
    await inside('for s in .incoming-1 .incoming-2; do mkdir -p $s/machines && echo staged > $s/machines/x.cc-cost; done; ' +
        'touch -t 200001010000 .incoming-1');
    assert.deepEqual(await store.read('all'), new Map());
    await store.write(new Map([['a.cc-cost', 'a']]));
    assert.deepEqual((await inside('ls -A')).split('\n').filter(Boolean).sort(), ['.incoming-2', 'a.cc-cost', 'machines']);
});

test('ssh (real): a write killed between moves leaves each file old or new; the next write works', SSH, async () => {
    const { address, r, remote, inside, store } = server();
    const names = ['a.cc-cost', 'machines/me/b.cc-cost', 'machines/me/c.cc-cost'];
    await store.write(new Map(names.map((name) => [name, 'old'])));
    // An mv that moves the first file, then kills the remote shell and the move loop, as a dropped connection would
    const bin = shQuote(`${r.dir}.bin`);
    const dir = (await remote(`mkdir -p ${bin} && cd ${bin} && cat > mv && chmod +x mv && pwd`, Buffer.from([
        '#!/bin/sh',
        'n=$(cat "$0.n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$0.n"',
        'if [ $n -ge 2 ]; then kill -9 $PPID; exit 1; fi',
        'exec /bin/mv "$@"',
    ].join('\n')))).trim();
    const killed = sshStore(address, runner(KEY, `PATH=${shQuote(dir)}:$PATH; export PATH; `));
    await assert.rejects(killed.write(new Map(names.map((name) => [name, 'new']))), SshError);
    const texts = await Promise.all(names.map((name) => inside(`cat ${shQuote(name)}`)));
    assert.deepEqual(texts.toSorted(), ['new', 'old', 'old'], texts.join());
    assert.equal((await inside('ls -A')).split('\n').filter((f) => f.startsWith('.incoming-')).length, 1, 'the killed write\'s staging is left');
    await store.write(new Map(names.map((name) => [name, 'newer'])));
    assert.deepEqual(await store.read('all'), new Map(names.map((name) => [name, 'newer'])));
});

test('ssh (real): a key the server does not accept fails as auth, with ssh\'s message', SSH, async () => {
    const wrong = path.join(tempDir(), 'wrong');
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-f', wrong]);
    const err = await sshStore(server().address, runner(wrong)).read('all').catch((e: unknown) => e);
    assert.ok(err instanceof SshError, String(err));
    assert.equal(err.kind, 'auth', err.message);
    assert.match(err.message, /Permission denied/);
});

test('ssh (real): a closed port fails as refused, with ssh\'s message', SSH, async () => {
    // A port on this computer that was just free: nothing listens there
    const port = await new Promise<number>((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = s.address() as net.AddressInfo;
            s.close(() => resolve(port));
        });
    });
    const err = await sshStore(`ssh://cc@127.0.0.1:${port}/data`, runner()).read('all').catch((e: unknown) => e);
    assert.ok(err instanceof SshError, String(err));
    assert.equal(err.kind, 'refused', err.message);
    assert.match(err.message, /Connection refused/);
});
