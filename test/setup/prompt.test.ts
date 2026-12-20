import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { painter } from '../../src/cli/format.ts';
import { Cancelled, checklist, input, select, track, type Tty } from '../../src/setup/prompt.ts';

// A terminal made of streams: keys are written to `input`, everything drawn collects in `out()`.
// `columns: null` for a terminal that does not say its width
function fake({ tty = true, columns = 40 as number | null } = {}) {
    const raw: boolean[] = [];
    let refs = 0;
    const input = Object.assign(new PassThrough(), {
        isTTY: tty,
        setRawMode(on: boolean) { raw.push(on); },
        ref() { refs++; },
        unref() { refs--; },
    });
    let written = '';
    const output = Object.assign(new Writable({ write(chunk, _enc, done) { written += chunk; done(); } }), { columns: columns ?? undefined, isTTY: true });
    const t: Tty = { input, output, paint: painter(false) };
    return { t, input, raw, refs: () => refs, out: () => written, shown: () => stripVTControlCharacters(written) };
}
const KEY = { up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', enter: '\r', space: ' ', ctrlC: '\x03', ctrlA: '\x01', ctrlD: '\x04', esc: '\x1b' };
// Each key in its own chunk, after the previous one is handled
async function keys(input: PassThrough, ...ks: string[]) {
    for (const k of ks) {
        input.write(k);
        await new Promise((r) => setImmediate(r));
    }
}
const choices = [{ label: 'One', value: 1 }, { label: 'Two', detail: 'second', value: 2 }, { label: 'Three', value: 3 }];

test('select: arrows wrap around, Enter picks; the terminal is left as found', async () => {
    const f = fake();
    const p = select(f.t, ['Head'], 'keys', choices);
    await keys(f.input, KEY.up, KEY.down, KEY.down, KEY.enter);
    assert.equal((await p).value, 2);
    assert.match(f.shown(), /Head\nkeys\n> 1\. One\n {2}2\. Two {4}second\n {2}3\. Three\n/);
    assert.match(f.shown(), /> 3\. Three/, 'up from the first wraps to the last');
    assert.deepEqual(f.raw, [true, false]);
    assert.equal(f.refs(), 0);
    assert.equal(f.input.isPaused(), true);
    assert.ok(f.out().startsWith('\x1b[?25l') && f.out().endsWith('\x1b[?25h'), 'cursor hidden while drawing, shown after');
    assert.ok(f.out().includes('\x1b[5A\r\x1b[0J'), 'a redraw first moves up over the rows it drew');
});

test('select: down wraps, a digit picks at once, other keys are ignored', async () => {
    const f = fake({ columns: null });
    const p = select(f.t, [], 'keys', choices, 2);
    await keys(f.input, KEY.down, KEY.left, 'x', '9', '0', KEY.ctrlA, '1');
    assert.equal((await p).value, 1);
    assert.match(f.shown(), /> 1\. One/);
});

test('select: the initial choice is clamped to the list', async () => {
    for (const [initial, value] of [[-3, 1], [7, 3]] as const) {
        const f = fake();
        const p = select(f.t, [], 'keys', choices, initial);
        await keys(f.input, KEY.enter);
        assert.equal((await p).value, value);
    }
});

test('select: a frame wider than the terminal counts the rows it wraps onto', async () => {
    const f = fake({ columns: 10 });
    const p = select(f.t, ['x'.repeat(25), ''], 'k', choices.slice(0, 1));
    await keys(f.input, KEY.down, KEY.enter);
    await p;
    assert.ok(f.out().includes('\x1b[6A'), 'three rows for the head, one for the empty line, one hint, one choice');
});

for (const [name, key] of [['q', 'q'], ['Ctrl+C', KEY.ctrlC], ['Esc', KEY.esc]] as const) {
    test(`select and checklist: ${name} cancels`, async () => {
        const f = fake();
        const p = assert.rejects(select(f.t, [], 'keys', choices), Cancelled);
        await keys(f.input, key);
        await p;
        assert.deepEqual(f.raw, [true, false]);
        assert.equal(f.refs(), 0);
        const g = fake();
        const q = assert.rejects(checklist(g.t, [], 'keys', choices.map((c) => ({ ...c, on: false }))), Cancelled);
        await keys(g.input, key);
        await q;
    });
}

test('select: input that ends while a menu waits cancels it', async () => {
    const f = fake();
    const p = assert.rejects(select(f.t, [], 'keys', choices), Cancelled);
    f.input.end();
    await p;
    assert.deepEqual(f.raw, [true, false]);
});

test('checklist: Space ticks and unticks, Enter needs one ticked, arrows wrap', async () => {
    const f = fake();
    const p = checklist(f.t, ['Head'], 'keys', choices.map((c, i) => ({ ...c, on: i === 0 })));
    assert.match(f.shown(), /> \[x\] One\n {2}\[ \] Two {4}second/);
    await keys(f.input, KEY.space, KEY.enter, 'x', KEY.up, KEY.space, KEY.down, KEY.down, KEY.space, KEY.enter);
    assert.deepEqual((await p).map((c) => c.value), [2, 3]);
    assert.match(f.shown(), /> \[ \] One/, 'Enter with nothing ticked keeps the menu open');
});

test('a menu or a question on input that is not a terminal cancels without waiting', async () => {
    const f = fake({ tty: false });
    await assert.rejects(select(f.t, [], 'keys', choices), Cancelled);
    await assert.rejects(checklist(f.t, [], 'keys', choices.map((c) => ({ ...c, on: true }))), Cancelled);
    await assert.rejects(input(f.t, 'Name?'), Cancelled);
    assert.equal(f.out(), '');
    assert.deepEqual(f.raw, []);
});

test('input: the typed line, trimmed, after "> " on the line below the question', async () => {
    const f = fake();
    const p = input(f.t, 'Name?');
    await keys(f.input, '  Work ', KEY.enter);
    assert.equal(await p, 'Work');
    assert.match(f.shown(), /Name\?\n> /);
    assert.equal(f.refs(), 0);
});

test('input: an empty answer is the empty string', async () => {
    const f = fake();
    const p = input(f.t, 'Name?');
    await keys(f.input, KEY.enter);
    assert.equal(await p, '');
});

test('input: Ctrl+C, Ctrl+D and a closed input cancel', async () => {
    for (const k of [KEY.ctrlC, KEY.ctrlD, null]) {
        const f = fake();
        const p = assert.rejects(input(f.t, 'Name?'), Cancelled);
        if (k) await keys(f.input, k);
        else f.input.end();
        await p;
        assert.equal(f.refs(), 0);
    }
});

test('track: counts written rows, wrapped ones too, and erases them', () => {
    const f = fake({ columns: 5 });
    const write = f.t.output.write;
    const scratch = track(f.t);
    f.t.output.write('ab\r\x1b[1mabc\x1b[22m\n');
    f.t.output.write('1234567\n');
    scratch.erase();
    assert.equal(f.t.output.write, write, 'the stream writes as before');
    assert.ok(f.out().endsWith('\r\x1b[3A\x1b[0J'));
    const none = track(f.t);
    none.erase();
    assert.ok(f.out().endsWith('\x1b[0J\r\x1b[0J'));
    const g = fake({ columns: null });
    const long = track(g.t);
    g.t.output.write('x'.repeat(81));
    long.erase();
    assert.ok(g.out().endsWith('\r\x1b[1A\x1b[0J'), 'an 80-column terminal when the width is unknown');
});

// The real process streams, posing as a terminal through test/fake-tty.mjs: each key is sent once what it
// answers has been drawn, and the process exits on its own once the questions are done.
function drive(steps: [RegExp, string][]) {
    return new Promise<{ code: number | null; out: string }>((resolve) => {
        const p = spawn(process.execPath, [
            '--import', pathToFileURL(path.join(import.meta.dirname, '..', 'fake-tty.mjs')).href,
            path.join(import.meta.dirname, 'prompt-driver.ts'),
        ]);
        let out = '';
        p.stdout.on('data', (d) => {
            out += d;
            const plain = stripVTControlCharacters(out);
            while (steps.length && steps[0]![0].test(plain)) p.stdin.write(steps.shift()![1]);
        });
        p.stderr.on('data', (d) => { out += d; });
        const kill = setTimeout(() => p.kill(), 30_000);
        p.on('exit', (code) => { clearTimeout(kill); resolve({ code, out: stripVTControlCharacters(out) }); });
    });
}

test('through a terminal: a choice and a typed answer, then the process exits by itself', async () => {
    const r = await drive([[/> 1\. One/, KEY.down], [/> 2\. Two/, KEY.enter], [/Name\?\n> /, 'Work\r']]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /picked 2, named Work/);
});

test('through a terminal: q cancels', async () => {
    const r = await drive([[/> 1\. One/, 'q']]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /cancelled/);
});
