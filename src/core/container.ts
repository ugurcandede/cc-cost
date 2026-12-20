// The .cc-cost container. Archive files are scripts a <script> tag can load from file://:
// ccCost("path", value); with one record per line. The CLI reads them as data and never evaluates them.

export const EXT = '.cc-cost';
export const CALL = 'ccCost';

export class ContainerError extends Error {
    readonly reason: 'format' | 'json';
    constructor(reason: 'format' | 'json') {
        super(`not a readable ${EXT} file (${reason})`);
        this.reason = reason;
    }
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && [Object.prototype, null].includes(Object.getPrototypeOf(v));

const block = (open: string, lines: string[], close: string) =>
    lines.length ? `${open}\n${lines.join(',\n')}\n${close}` : open + close;

// Values JSON.stringify leaves out of an object and writes as null in an array
const SKIPPED = ['undefined', 'function', 'symbol'];

// One line per entry, leaving out what JSON.stringify leaves out
const entries = (o: Record<string, unknown>, line: (key: string, value: unknown) => string) =>
    Object.entries(o).filter(([, v]) => !SKIPPED.includes(typeof v)).map(([k, v]) => line(k, v));

const json = (key: string, value: unknown) => `${JSON.stringify(key)}:${JSON.stringify(value)}`;

const property = (key: string, value: unknown) =>
    Array.isArray(value) ? `${JSON.stringify(key)}:${block('[', Array.from(value, (v) => JSON.stringify(v) ?? 'null'), ']')}`
    : isPlain(value) ? `${JSON.stringify(key)}:${block('{', entries(value, json), '}')}`
    : json(key, value);

export function wrap(path: string, value: unknown): string {
    const body = isPlain(value) ? block('{', entries(value, property), '}') : JSON.stringify(value);
    return `${CALL}(${JSON.stringify(path)},\n${body}\n);\n`;
}

const SHAPE = new RegExp(String.raw`^\s*${CALL}\(\s*("(?:[^"\\\r\n]|\\.)*")\s*,([\s\S]*)\)\s*;?\s*$`);

export function unwrap(text: string): { path: string; value: unknown } {
    const m = SHAPE.exec(text.replace(/^\uFEFF/, ''));
    if (!m) throw new ContainerError('format');
    try {
        return { path: JSON.parse(m[1]!), value: JSON.parse(m[2]!) };
    } catch {
        throw new ContainerError('json');
    }
}
