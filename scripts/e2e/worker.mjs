// A fake beacon-api Worker on a machine container's loopback: node worker.mjs <file>
// Each POST is appended to <file> as one JSON line ({ path, body }) and answered 204; while <file>.hang exists, a
// request gets no answer at all.
import fs from 'node:fs';
import http from 'node:http';

const [file] = process.argv.slice(2);
http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
        fs.appendFileSync(file, JSON.stringify({ path: req.url, body: JSON.parse(body) }) + '\n');
        if (!fs.existsSync(file + '.hang')) res.writeHead(204).end();
    });
}).listen(8787, '127.0.0.1');
