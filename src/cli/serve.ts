// The page handed to the browser from memory (SSH mode, `report --serve`, `report --keep`): the files as the store reads
// them, on 127.0.0.1 under a path nobody can guess. Each page load reads the store again, and the page's files come from
// that read until the next one. Its address carries ?serve=1, which has the page ask for ./alive every 5 s and send ./bye
// when it is closed (dashboard/main.ts). The server stops 2 s after a bye that no request follows (a reload asks again at
// once), 70 s after the last request (a hidden tab's timers may run once a minute), or 30 s after it started if none came.
// With `keep` (report --keep) it has a fixed port and path for a bookmark, no ?serve=1 and no timers: it serves until
// the process is stopped. Requests naming another host (a DNS rebinding page) are refused. Nothing is written to disk.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PAGE } from './page.ts';

export type Listen = (handler: http.RequestListener, port?: number) => Promise<{ port: number; close(): Promise<void> }>;
export type After = (ms: number, fn: () => void) => () => void; // a timer, and what cancels it

// A port on this computer only: the one given, else a free one
export const listenLocal: Listen = (handler, port = 0) => new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
        port: (server.address() as AddressInfo).port,
        close: () => new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
        }),
    }));
});

// The archive's files are scripts (core/container.ts): a server sending nosniff must call them JavaScript
const TYPES = new Map([
    ['html', 'text/html; charset=utf-8'], ['css', 'text/css; charset=utf-8'], ['js', 'text/javascript; charset=utf-8'], ['cc-cost', 'text/javascript; charset=utf-8'],
]);

// What the page sends while it is open, and when it closes
const ALIVE = 'alive', BYE = 'bye';

// report --keep's address: the port and the path stay the same between runs
export interface Keep {
    port: number;
    token: string;
}

type Files = Map<string, string>;

// `files`: the store as read before the server starts, which the first page load takes; `load` reads it again
export async function serve(files: Files, load: () => Promise<Files>, deps: { listen: Listen; after: After }, keep?: Keep) {
    const token = keep?.token ?? randomBytes(16).toString('hex');
    const prefix = `/${token}/`;
    let primed: Promise<Files> | undefined = Promise.resolve(files);
    let current: Promise<Files> | undefined = primed;

    let ended!: () => void;
    const closed = new Promise<void>((resolve) => (ended = resolve));
    const stop = () => {
        cancel();
        void server.close().then(ended);
    };
    const after: After = (ms, fn) => (keep ? () => {} : deps.after(ms, fn));
    let cancel: () => void;

    const server = await deps.listen(async (req, res) => {
        if (![`127.0.0.1:${server.port}`, `localhost:${server.port}`].includes(req.headers.host ?? '')) return void res.writeHead(403).end();
        const p = req.url!.split('?')[0]!;
        if (!p.startsWith(prefix)) return void res.writeHead(404).end();
        cancel();
        let file = '';
        try {
            file = decodeURIComponent(p.slice(prefix.length)) || PAGE;
        } catch {
            // not a path: nothing here
        }
        cancel = after(file === BYE ? 2_000 : 70_000, stop);
        if (file === ALIVE || file === BYE) return void res.writeHead(204).end();
        if (file === PAGE) {
            current = primed ?? load();
            primed = undefined;
        }
        const read = (current ??= load());
        let got;
        try {
            got = await read;
        } catch (e) {
            if (current === read) current = undefined; // the next request reads again
            return void res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end((e as Error).message);
        }
        const body = got.get(file);
        if (body === undefined) return void res.writeHead(404).end();
        res.writeHead(200, {
            'Content-Type': TYPES.get(file.slice(file.lastIndexOf('.') + 1)) ?? 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
        });
        res.end(body);
    }, keep?.port);
    cancel = after(30_000, stop);
    return { url: `http://127.0.0.1:${server.port}${prefix}${keep ? '' : '?serve=1'}`, closed, stop };
}
