#!/usr/bin/env node
// The process entry, and the only file that reads the process: it builds the real io and system, then runs the
// command line, only when it is the process's main module, so an import runs nothing. Left out of the coverage gate
// and of test/core/all-files.test.ts: what it does is read the real process, which tests never use; they spawn it.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Exec } from '../setup/schedule.ts';
import type { Launch } from './commands/dashboard.ts';
import type { Io } from './context.ts';
import { run, type RunDeps } from './main.ts';
import { pageFiles } from './page.ts';
import { listenLocal, type After } from './serve.ts';

const argv = process.argv.slice(2);
const given = (...names: string[]) => names.some((n) => argv.includes(n));

// Questions need a terminal on both ends; --yes, schedulers, hooks and pipes take the defaults instead
function realIo(): Io {
    const { stdin, stdout, env } = process;
    return {
        out: (s) => console.log(s),
        err: (s) => console.error(s),
        env,
        platform: process.platform,
        now: () => new Date(),
        interactive: !given('--yes', '-y') && !!stdin.isTTY && !!stdout.isTTY,
        color: !!stdout.isTTY && !env.NO_COLOR && !given('--no-color'),
        input: stdin as Io['input'],
        output: stdout,
    };
}

// A command that could not start, or was stopped at its timeout, has no status; its error takes stderr's place
const exec: Exec = (cmd, args, input, opts) => {
    const r = spawnSync(cmd, args, { input, encoding: 'utf8', windowsHide: true, timeout: opts?.timeout, ...(opts?.inherit && { stdio: 'inherit' as const }) });
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    return {
        status: r.status, stdout: r.stdout ?? '', stderr: (r.status === null ? r.error?.message : undefined) ?? r.stderr ?? '',
        ...(timedOut && { timedOut: true as const }),
    };
};

// The browser opener, not waited for: one may run the browser in the foreground, which would hold the command (and
// the page's server) until the browser closes. Detached: the browser it starts is the user's, not this command's.
const launch: Launch = (cmd, args) => new Promise((resolve) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
        child.unref();
        resolve(true);
    });
});

const after: After = (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
};

// The built page: beside dist/cli.js, or in dist/ of a checkout run from its sources (yarn dev builds it there)
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.basename(here) === 'dist' ? here : path.join(here, '..', '..', 'dist');

// The script node was started with; none (node -e, a REPL) or one that is gone is not this file. import.meta.main is not on Node 22.
function started(): string | undefined {
    try {
        return fs.realpathSync(process.argv[1]!);
    } catch {
        return undefined;
    }
}
const script = started();
if (script === fs.realpathSync(fileURLToPath(import.meta.url))) {
    const deps: RunDeps = {
        self: { node: process.execPath, script },
        exec,
        uid: process.getuid?.() ?? 0, // launchd's domain; no such id on Windows
        pageFiles: () => pageFiles(dist),
        launch,
        listen: listenLocal,
        after,
    };
    process.exitCode = await run(argv, realIo(), deps);
}
