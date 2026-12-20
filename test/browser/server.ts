import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

// A plain static file server, like `python3 -m http.server`: an unknown extension such as .cc-cost
// goes out as application/octet-stream.
const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.cc-cost': 'application/octet-stream',
};

export function serveFolder(root: string): Promise<{ url: string; close(): Promise<void> }> {
    const base = path.resolve(root);
    const server = http.createServer((req, res) => {
        let file = '';
        let body: Buffer | undefined;
        try {
            file = path.join(base, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
            if (file.startsWith(base + path.sep)) body = fs.readFileSync(file);
        } catch {
            // malformed path, missing file, a folder or an unreadable file: all answered 404
        }
        if (!body) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                url: `http://127.0.0.1:${port}`,
                close: () => new Promise((done) => {
                    server.close(() => done());
                    server.closeAllConnections();
                }),
            });
        });
    });
}
