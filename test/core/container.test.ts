import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContainerError, unwrap, wrap } from '../../src/core/container.ts';

const month = {
    rows: [{ d: '2026-12-08', p: 'api', t: [1, 2] }, { d: '2026-12-09', p: 'ui', t: [3] }],
    hourly: [],
    sessions: { s1: { p: 'api', first: 'a', last: 'b' } },
    limits: [],
};

test('wrap writes one record per line', () => {
    assert.equal(wrap('machines/OFFICE-PC/2026-12', month), [
        'ccCost("machines/OFFICE-PC/2026-12",',
        '{',
        '"rows":[',
        '{"d":"2026-12-08","p":"api","t":[1,2]},',
        '{"d":"2026-12-09","p":"ui","t":[3]}',
        '],',
        '"hourly":[],',
        '"sessions":{',
        '"s1":{"p":"api","first":"a","last":"b"}',
        '},',
        '"limits":[]',
        '}',
        ');',
        '',
    ].join('\n'));
});

test('wrap then unwrap gives the same path and value', () => {
    for (const value of [month, { machines: ['a', 'b'] }, { schema: 4, machine: 'x', months: [] }, [1, 2], 'text', 3, null, {}]) {
        assert.deepEqual(unwrap(wrap('p', value)), { path: 'p', value });
    }
});

test('wrap treats undefined as JSON does', () => {
    assert.deepEqual(unwrap(wrap('p', { a: 1, b: undefined })).value, { a: 1 });
    assert.deepEqual(unwrap(wrap('p', { a: [1, undefined] })).value, { a: [1, null] });
    assert.deepEqual(unwrap(wrap('p', { a: { x: undefined, y: 2 } })).value, { a: { y: 2 } });
});

test('wrap writes holes in an array as null, as JSON does', () => {
    assert.deepEqual(unwrap(wrap('p', { a: [, 1] })).value, { a: [null, 1] });
});

test('wrap leaves out functions and symbols as JSON does', () => {
    const fn = () => 1;
    assert.deepEqual(unwrap(wrap('p', { a: 1, f: fn, s: Symbol() })).value, { a: 1 });
    assert.deepEqual(unwrap(wrap('p', { a: [fn, Symbol()] })).value, { a: [null, null] });
    assert.deepEqual(unwrap(wrap('p', { o: { a: 1, f: fn, s: Symbol() } })).value, { o: { a: 1 } });
    assert.deepEqual(unwrap(wrap('p', { o: { a: [fn, Symbol()] } })).value, { o: { a: [null, null] } });
});

test('names stay data: quotes, backslash, </script>, line separators, non-ASCII', () => {
    const names = ['a"b', 'a\\b', '</script>");alert(1);//', 'line\u2028sep\u2029x', "Uğur's Mac #1 %20", 'x\ny'];
    for (const n of names) {
        const text = wrap(`machines/${n}`, { rows: [{ p: n }] });
        assert.deepEqual(unwrap(text), { path: `machines/${n}`, value: { rows: [{ p: n }] } });
        assert.equal(text.split('\n')[0], `ccCost(${JSON.stringify(`machines/${n}`)},`);
    }
});

test('the same value always gives the same text', () => {
    assert.equal(wrap('p', month), wrap('p', structuredClone(month)));
});

test('unwrap reads CRLF, a BOM, and a hand-written one-line call', () => {
    const crlf = wrap('pricing', { overrides: { m: [1, 2, 3, 4, 5] } }).replace(/\n/g, '\r\n');
    assert.deepEqual(unwrap('\uFEFF' + crlf).value, { overrides: { m: [1, 2, 3, 4, 5] } });
    assert.deepEqual(unwrap('ccCost("pricing",{"overrides":{}})').value, { overrides: {} });
    assert.deepEqual(unwrap('  ccCost( "pricing" , {"a":1} ) ;  \n').value, { a: 1 });
});

test('a damaged file is refused with a reason, never half-read', () => {
    const whole = wrap('p', month);
    const cases: [string, 'format' | 'json'][] = [
        ['', 'format'],
        ['{"rows":[]}', 'format'],
        [whole.slice(0, whole.length - 5), 'format'],
        [whole.replace('"rows":[', '"rows":['.slice(0, -1)), 'json'],
        ['ccCost("p",\n{"a":1,}\n);', 'json'],
        ['ccCost("p\\x",\n{}\n);', 'json'],
        ['other("p",\n{}\n);', 'format'],
    ];
    for (const [text, reason] of cases) {
        assert.throws(() => unwrap(text), (e) => e instanceof ContainerError && e.reason === reason, JSON.stringify(text.slice(0, 40)));
    }
});
