// A tar archive in memory, so a store moves a folder to or from a server in one stream.
// Writes plain ustar (a pax header only for a path ustar cannot hold), which GNU, BSD and BusyBox tar
// all extract; reads what those three write: ustar prefixes, GNU long names and pax paths.
import zlib from 'node:zlib';

export const gzip = (b: Buffer) => zlib.gzipSync(b);
export const gunzip = (b: Buffer) => zlib.gunzipSync(b);

const BLOCK = 512;
const padding = (size: number) => Buffer.alloc((BLOCK - size % BLOCK) % BLOCK);
const sum = (b: Buffer) => b.reduce((a, c) => a + c, 0);
// The checksum adds the header's bytes, counting its own field as spaces
const checksum = (h: Buffer) => sum(h) - sum(h.subarray(148, 156)) + 8 * 0x20;
// A text field ends at its first NUL or fills its width
const field = (b: Buffer, start: number, end: number) => b.toString('utf8', start, end).replace(/\0.*/s, '');

function octal(h: Buffer, start: number, width: number): number {
    const s = field(h, start, start + width).trim();
    if (!/^[0-7]+$/.test(s)) throw new Error('tar: bad header');
    return parseInt(s, 8);
}

function header(name: Buffer, size: number, mtime: number, type: string, prefix: Buffer = Buffer.alloc(0)): Buffer {
    const h = Buffer.alloc(BLOCK);
    name.copy(h, 0, 0, 100);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write(mtime.toString(8).padStart(11, '0') + '\0', 136);
    h.write(type, 156);
    h.write('ustar\u000000', 257);
    h.write('0000000\0', 329);
    h.write('0000000\0', 337);
    prefix.copy(h, 345);
    h.write(checksum(h).toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
}

// Splits a path at a `/` into ustar's name (≤100 bytes) and prefix (≤155); [] when no `/` allows it
function split(p: Buffer): Buffer[] {
    if (p.length <= 100) return [p];
    for (let i = p.indexOf('/'); i !== -1 && i <= 155; i = p.indexOf('/', i + 1)) {
        if (p.length - i - 1 <= 100) return [p.subarray(i + 1), p.subarray(0, i)];
    }
    return [];
}

// Every entry carries `mtime` (seconds), so extracted files show when they were packed
export function packTar(files: Map<string, string>, mtime: number = Math.floor(Date.now() / 1000)): Buffer {
    const out: Buffer[] = [];
    for (const [p, text] of files) {
        const path = Buffer.from(p);
        let [name, prefix] = split(path);
        if (!name) {
            // "<length> path=<path>\n", the length counting its own digits
            const n = Buffer.byteLength(` path=${p}\n`);
            const record = Buffer.from(`${n + String(n + String(n).length).length} path=${p}\n`);
            out.push(header(Buffer.from('PaxHeader'), record.length, mtime, 'x'), record, padding(record.length));
            name = path;
        }
        const data = Buffer.from(text);
        out.push(header(name, data.length, mtime, '0', prefix), data, padding(data.length));
    }
    out.push(Buffer.alloc(2 * BLOCK));
    return Buffer.concat(out);
}

// The path in a pax header's records, if any
function paxPath(data: Buffer): string | undefined {
    const s = data.toString('latin1'); // one char per byte, as the lengths count bytes
    let path: string | undefined;
    for (let at = 0; at < s.length;) {
        const m = /^([1-9]\d*) ([^=\n]*)=/.exec(s.slice(at));
        const end = at + Number(m?.[1]);
        if (!m || s[end - 1] !== '\n') throw new Error('tar: bad pax header');
        if (m[2] === 'path') path = data.toString('utf8', at + m[0].length, end - 1);
        at = end;
    }
    return path;
}

export function unpackTar(buf: Buffer): Map<string, string> {
    const files = new Map<string, string>();
    let long: string | undefined; // a GNU long name or pax path, for the entry that follows
    for (let at = 0; ;) {
        if (at + BLOCK > buf.length) throw new Error('tar: truncated archive');
        const h = buf.subarray(at, at + BLOCK);
        if (h.every((b) => b === 0)) return files;
        if (checksum(h) !== octal(h, 148, 8)) throw new Error('tar: bad header');
        const size = octal(h, 124, 12);
        if (at + BLOCK + size > buf.length) throw new Error('tar: truncated archive');
        const data = buf.subarray(at + BLOCK, at + BLOCK + size);
        at += BLOCK + size + padding(size).length;
        const type = h.toString('latin1', 156, 157);
        if (type === 'L') long = field(data, 0, size);
        else if (type === 'x') long = paxPath(data) ?? long;
        else if (type !== 'g') {
            // The prefix field is ustar's; GNU's own format keeps other data there
            const prefix = h.toString('latin1', 257, 263) === 'ustar\0' ? field(h, 345, 500) : '';
            const name = long ?? (prefix ? `${prefix}/` : '') + field(h, 0, 100);
            if (type === '0' || type === '\0') files.set(name.replace(/^(\.\/)+/, ''), data.toString('utf8'));
            long = undefined;
        }
    }
}
