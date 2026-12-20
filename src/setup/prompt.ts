import readline from 'node:readline';
import readlinePromises from 'node:readline/promises';
import { stripVTControlCharacters } from 'node:util';
import type { Painter } from '../cli/format.ts';

// Setup's questions: arrow-key menus drawn in raw mode, and free text typed on its own "> " line.

// The terminal the questions use: the process's stdin and stdout in a real run (from io), streams in tests
export interface Tty {
    input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode(on: boolean): unknown; ref(): unknown; unref(): unknown };
    output: NodeJS.WritableStream & { columns?: number };
    paint: Painter;
}

export interface Choice<T> {
    label: string;
    detail?: string; // dimmed, after the label
    value: T;
}

// The user pressed q, Esc or Ctrl+C, the input ended, or it is not a terminal to ask on
export class Cancelled extends Error {}

const width = (t: Tty) => t.output.columns || 80;

// Rows a frame takes, counting lines the terminal wraps, so the redraw moves up exactly that far
const rows = (t: Tty, lines: string[]) =>
    lines.reduce((n, l) => n + Math.max(1, Math.ceil(stripVTControlCharacters(l).length / width(t))), 0);

// Draws render() and redraws it after every key until onKey returns a result.
// The input keeps the process alive only while a question waits; once answered, cc-cost may exit.
function keyLoop<T>(t: Tty, render: () => string[], onKey: (str: string | undefined, key: readline.Key) => { done: T } | 'redraw' | undefined): Promise<T> {
    const { input, output } = t;
    // a pipe never sends a key a menu could wait for
    if (!input.isTTY) return Promise.reject(new Cancelled());
    return new Promise((resolve, reject) => {
        let drawn = 0;
        const erase = () => {
            if (drawn) output.write(`\x1b[${drawn}A\r\x1b[0J`);
            drawn = 0;
        };
        const draw = () => {
            erase();
            const lines = render();
            output.write(lines.join('\n') + '\n');
            drawn = rows(t, lines);
        };
        // the input closed while the menu waits: no key will ever come
        const ended = () => {
            finish();
            reject(new Cancelled());
        };
        const finish = () => {
            input.off('end', ended);
            input.off('keypress', listener);
            input.setRawMode(false);
            input.pause();
            input.unref();
            erase();
            output.write('\x1b[?25h');
        };
        const listener = (str: string | undefined, key: readline.Key) => {
            if ((key.ctrl && key.name === 'c') || key.name === 'escape' || key.name === 'q') {
                finish();
                return reject(new Cancelled());
            }
            const r = onKey(str, key);
            if (r === 'redraw') draw();
            else if (r) {
                finish();
                resolve(r.done);
            }
        };
        readline.emitKeypressEvents(input);
        input.ref();
        input.setRawMode(true);
        input.resume();
        output.write('\x1b[?25l');
        input.on('keypress', listener);
        input.once('end', ended);
        draw();
    });
}

const row = (t: Tty, on: boolean, text: string) => (on ? t.paint(['bold', 'cyan'], '> ') + t.paint('bold', text) : '  ' + text);
const withDetail = (t: Tty, label: string, detail: string | undefined, pad: number) => (detail ? label.padEnd(pad) + '  ' + t.paint('dim', detail) : label);

// One of several choices: ↑↓ or 1-9, then Enter
export function select<T>(t: Tty, head: string[], hint: string, choices: Choice<T>[], initial = 0): Promise<Choice<T>> {
    let at = Math.min(Math.max(initial, 0), choices.length - 1);
    const pad = Math.max(...choices.map((c) => c.label.length));
    return keyLoop(
        t,
        () => [
            ...head,
            t.paint('dim', hint),
            ...choices.map((c, i) => row(t, i === at, `${t.paint('dim', `${i + 1}.`)} ${withDetail(t, c.label, c.detail, pad)}`)),
        ],
        (str, key) => {
            if (key.name === 'up') at = (at - 1 + choices.length) % choices.length;
            else if (key.name === 'down') at = (at + 1) % choices.length;
            else if (key.name === 'return' || key.name === 'enter') return { done: choices[at]! };
            else if (str && /^[1-9]$/.test(str) && Number(str) <= choices.length) return { done: choices[Number(str) - 1]! };
            else return undefined;
            return 'redraw';
        },
    );
}

// Any number of choices: Space ticks, Enter confirms once at least one is ticked
export function checklist<T>(t: Tty, head: string[], hint: string, choices: (Choice<T> & { on: boolean })[]): Promise<Choice<T>[]> {
    let at = 0;
    const on = choices.map((c) => c.on);
    const pad = Math.max(...choices.map((c) => c.label.length));
    return keyLoop(
        t,
        () => [
            ...head,
            t.paint('dim', hint),
            ...choices.map((c, i) => row(t, i === at, `${on[i] ? t.paint('green', '[x]') : '[ ]'} ${withDetail(t, c.label, c.detail, pad)}`)),
        ],
        (_str, key) => {
            if (key.name === 'up') at = (at - 1 + choices.length) % choices.length;
            else if (key.name === 'down') at = (at + 1) % choices.length;
            else if (key.name === 'space') on[at] = !on[at];
            else if ((key.name === 'return' || key.name === 'enter') && on.some(Boolean)) return { done: choices.filter((_, i) => on[i]) };
            else return undefined;
            return 'redraw';
        },
    );
}

// Counts the rows written from now on, typed answers included, so a finished exchange can be wiped
// and replaced by a one-line summary.
export function track(t: Tty) {
    const { output } = t;
    let n = 0;
    let col = 0;
    const write = output.write;
    output.write = function (this: typeof output, chunk: unknown, ...rest: unknown[]) {
        for (const ch of stripVTControlCharacters(String(chunk))) {
            if (ch === '\n') {
                n++;
                col = 0;
            } else if (ch === '\r') col = 0;
            else if (++col > width(t)) {
                n++;
                col = 1;
            }
        }
        return (write as (...a: unknown[]) => boolean).call(this, chunk, ...rest);
    } as typeof output.write;
    return {
        erase() {
            output.write = write;
            output.write(`\r${n ? `\x1b[${n}A` : ''}\x1b[0J`);
            n = 0;
        },
    };
}

// Free text after "> " on the line below the question
export function input(t: Tty, question: string): Promise<string> {
    const { input, output } = t;
    if (!input.isTTY) return Promise.reject(new Cancelled());
    input.ref();
    const rl = readlinePromises.createInterface({ input, output });
    const abort = new AbortController();
    rl.on('SIGINT', () => abort.abort());
    // Ctrl+D or a closed input closes the interface without settling the question
    rl.on('close', () => abort.abort());
    return rl.question(question + '\n> ', { signal: abort.signal }).then(
        (answer) => answer.trim(),
        // the only way the question fails: aborted by one of the two above
        () => { throw new Cancelled(); },
    ).finally(() => {
        rl.close();
        input.unref();
    });
}
