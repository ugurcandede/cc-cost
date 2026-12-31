import path from 'node:path';
import { folderStore } from '../../src/store/folder.ts';
import { shQuote } from '../../src/store/remote.ts';
import { spawnRunner, type Runner } from '../../src/store/ssh.ts';
import { gunzip, gzip, packTar, unpackTar } from '../../src/store/tar.ts';

// The server's side of ssh in `home` as the remote home folder: run by the local shell, or where there is none (Windows)
// played by a folder store, which reads (every file but backup/, or backup/ only: the SSH store keeps what its
// selection names) and writes; the folder is the one the command enters. The commands themselves: test/store/ssh.test.ts.
export const remoteSide = (home: string): Runner => process.platform === 'win32' ? played(home) : (args, input) => spawnRunner('sh')(['-c', `cd ${shQuote(home)} && ${args.at(-1)}`], input);

const played = (home: string): Runner => async (args, input) => {
    const command = args.at(-1)!;
    const store = folderStore(path.join(home, /cd '\\''([^']*)'\\''/.exec(command)![1]!));
    let stdout = Buffer.alloc(0);
    if (command.includes('tar -xzf -')) await store.write(unpackTar(gunzip(input!)));
    else if (command.includes('tar -czf -')) {
        const files = await store.read(command.includes('./backup; fi') ? 'backup' : 'all');
        if (files.size) stdout = gzip(packTar(files));
    } else throw new Error(`not played: ${command}`);
    return { status: 0, stdout, stderr: '' };
};
